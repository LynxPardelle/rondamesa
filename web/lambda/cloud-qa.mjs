// Acceptance against deployed RondaMesa environments. Prerequisites: Chromium, Python + boto3,
// local AWS credentials authorized for the selected stack, Cognito QA users and test data.
import { lookup } from 'node:dns/promises';
import { isIPv4 } from 'node:net';
import { chromium } from 'playwright-core';
import { spawnSync } from 'node:child_process';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

const python = process.env.PYTHON || 'python';
const helper = `
import sys,json,boto3
from botocore.exceptions import ClientError
from boto3.dynamodb.conditions import Key
p=json.load(sys.stdin)
region="us-east-1"
stack="rondamesa-"+p["stage"]
cf=boto3.client("cloudformation",region_name=region)
try:
  raw=cf.describe_stacks(StackName=stack)["Stacks"][0]
  out={x["OutputKey"]:x["OutputValue"] for x in raw.get("Outputs",[])}
  mode=p["mode"]
  if mode=="outputs":
    print(json.dumps(out))
  elif mode in ("user","remove"):
    cognito=boto3.client("cognito-idp",region_name=region)
    pool=out["HostUserPoolId"]
    email=p["email"]
    assert email.startswith("qa-rondamesa-") and email.endswith("@example.invalid")
    if mode=="remove":
      try: cognito.admin_delete_user(UserPoolId=pool,Username=email)
      except cognito.exceptions.UserNotFoundException: pass
    else:
      r=cognito.admin_create_user(UserPoolId=pool,Username=email,MessageAction="SUPPRESS",UserAttributes=[{"Name":"email","Value":email},{"Name":"email_verified","Value":"true"}])
      try:
        cognito.admin_set_user_password(UserPoolId=pool,Username=r["User"]["Username"],Password=p["password"],Permanent=True)
      except Exception:
        cognito.admin_delete_user(UserPoolId=pool,Username=r["User"]["Username"])
        raise
  elif mode=="remove-fixture":
    db=boto3.resource("dynamodb",region_name=region).Table(out["DataTable"])
    pk="SESSION#"+p["id"]
    state=db.get_item(Key={"pk":pk,"sk":"STATE"},ConsistentRead=True).get("Item")
    if state:
      assert state["hostId"]==p["host"] and state["name"]==p["name"] and p["name"].startswith("QA RondaMesa "), "unexpected fixture"
      rows=db.query(KeyConditionExpression=Key("pk").eq(pk),ConsistentRead=True)["Items"]
      for row in rows:
        if row["sk"].startswith("CONNECTION#"):
          db.delete_item(Key={"pk":row["sk"],"sk":"BINDING"})
        db.delete_item(Key={"pk":pk,"sk":row["sk"]})
      for key in p["aux"]:
        assert key["pk"].startswith(("INVITATION#","RESUME#","TICKET#"))
        previous=db.get_item(Key=key,ConsistentRead=True).get("Item")
        if previous and previous.get("sessionId")==p["id"]: db.delete_item(Key=key)
except ClientError as err:
  print(err.response.get("Error",{}).get("Code","AWS_ERROR"),file=sys.stderr)
  sys.exit(1)
`;

function aws(payload) {
  const result = spawnSync(python, ['-c', helper], {
    input: JSON.stringify(payload),
    encoding: 'utf8',
    windowsHide: true,
  });
  if (result.status !== 0)
    throw new Error(
      'AWS QA ' +
        payload.mode +
        ' falló (' +
        (/^[\w]+$/.test(result.stderr?.trim() || '!') ? result.stderr.trim() : 'ERROR') +
        ')',
    );
  return result.stdout.trim() ? JSON.parse(result.stdout) : undefined;
}

function cleanError(error) {
  if (error?.name === 'TimeoutError') return 'Tiempo de espera agotado';
  if (error?.code === 'ERR_ASSERTION') return 'Resultado distinto al esperado';
  return String(error?.message || 'Error de QA')
    .split('\n')[0]
    .replace(/https?:\/\/\S+/gi, '[URL]')
    .replace(/[A-Za-z0-9_-]{40,}/g, '[omitido]');
}

export async function withHost(stage, check) {
  if (!['development', 'testing', 'production'].includes(stage))
    throw new Error('Ambiente inválido');
  const outputs = aws({ mode: 'outputs', stage });
  const origin =
    'https://' + (stage === 'production' ? '' : stage + '-') + 'rondamesa.lynxpardelle.com';
  assert.equal(outputs.FrontendUrl, origin);
  const hostname = new URL(origin).hostname;
  const args = [];
  try {
    await lookup(hostname);
  } catch (e) {
    if (e.code !== 'ENOTFOUND') throw e;
    const answer = await fetch('https://dns.google/resolve?type=A&name=' + hostname).then((r) =>
      r.json(),
    );
    const ip = answer.Answer?.find(
      (a) => a.name === hostname + '.' && a.type === 1 && isIPv4(a.data),
    )?.data;
    if (!ip) throw new Error('El dominio aún no tiene dirección pública');
    console.log(
      stage +
        ': el resolvedor del sistema todavía no ve el dominio; Chromium usará la respuesta de DNS público con validación TLS.',
    );
    args.push('--host-resolver-rules=MAP ' + hostname + ' ' + ip);
  }
  const email = 'qa-rondamesa-' + randomUUID() + '@example.invalid';
  const password = 'Q!7a' + randomBytes(32).toString('base64url');
  let browser,
    userCreated = false,
    phase = 'crear usuario';
  try {
    browser = await chromium.launch({
      executablePath: process.env.CHROMIUM_PATH || undefined,
      headless: true,
      args,
    });
    const ownerContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const owner = await ownerContext.newPage();
    const guest = await browser.newContext({ viewport: { width: 360, height: 780 } });
    phase = 'comprobar configuración del dominio antes de crear la cuenta';
    const configResponse = await owner.goto(origin + '/runtime-config.json');
    assert.equal(configResponse.status(), 200);
    const runtime = await configResponse.json();
    assert.equal(runtime.clientId, outputs.HostClientId);
    assert.equal(runtime.socketUrl, outputs.WebSocketUrl);
    const identity = new URL(runtime.cognitoDomain);
    assert.equal(identity.protocol, 'https:');
    assert.match(
      identity.hostname,
      /^rondamesa-(development|testing|production)-\d{12}-us-east-1\.auth\.us-east-1\.amazoncognito\.com$/,
    );
    phase = 'crear usuario';
    aws({ mode: 'user', stage, email, password });
    userCreated = true;
    owner.setDefaultTimeout(45000);
    phase = 'abrir consola y formulario Cognito';
    await owner.goto(origin);
    await owner.getByRole('button', { name: 'Ingresar como anfitrión' }).click();
    await owner.waitForURL((url) => url.origin === identity.origin);
    phase = 'ingresar con PKCE';
    await owner
      .locator('input[name="username"]:visible, input[type="email"]:visible')
      .first()
      .fill(email);
    await owner.locator('input[type="password"]:visible').first().fill(password);
    await owner
      .locator('button[type="submit"]:visible,input[type="submit"]:visible')
      .first()
      .click();
    await owner.waitForURL((url) => url.origin === origin);
    await owner.getByLabel('Nombre de la mesa').waitFor();
    const token = await owner.evaluate(
      () => JSON.parse(sessionStorage.getItem('rondamesa.host')).value,
    );
    phase = 'recorrido de la mesa';
    return await check({ owner, guest, browser, origin, config: runtime, outputs, token });
  } catch (e) {
    throw new Error(stage + ' / ' + phase + ' / ' + cleanError(e));
  } finally {
    try {
      await browser?.close();
    } finally {
      if (userCreated) aws({ mode: 'remove', stage, email });
    }
  }
}

export function cleanupFixture(stage, id, host, name, aux = []) {
  if (
    !['development', 'testing', 'production'].includes(stage) ||
    !/^[0-9a-f-]{36}$/.test(id) ||
    !name.startsWith('QA RondaMesa ')
  )
    throw new Error('Fixture inválido');
  return aws({ mode: 'remove-fixture', stage, id, host, name, aux });
}

async function acceptance(stage) {
  return withHost(stage, async ({ owner, guest, origin, token, config }) => {
    const name = 'QA RondaMesa ' + randomUUID();
    const host = JSON.parse(Buffer.from(token.split('.')[1], 'base64url')).sub;
    let sessionId,
      step = 'crear mesa';
    const aux = [];
    const collect = (pk, sk, secret) => {
      if (typeof secret === 'string')
        aux.push({ pk: pk + createHash('sha256').update(secret).digest('hex'), sk });
    };
    function recordTicket(resp) {
      if (resp.ok() && /\/(tickets|join|resume)$/.test(new URL(resp.url()).pathname))
        void resp
          .json()
          .then((data) => {
            collect('TICKET#', 'CONNECT', data.ticket);
            collect('RESUME#', 'GUEST', data.resumeToken);
          })
          .catch(() => {});
    }
    owner.on('response', recordTicket);
    try {
      step = 'abrir registro público sin enviar el formulario';
      const visitor = await guest.newPage();
      await visitor.goto(origin);
      await visitor.getByRole('button', { name: 'Ingresar como anfitrión' }).click();
      const issuerOrigin = new URL(config.cognitoDomain).origin;
      await visitor.waitForURL((url) => url.origin === issuerOrigin);
      const signup = visitor.locator('a[href*="/signup"]:visible').first();
      await signup.click();
      await visitor.waitForURL(
        (url) => url.origin === issuerOrigin && url.pathname.includes('signup'),
      );
      const returnTo = new URL(visitor.url()).searchParams.get('redirect_uri');
      assert.equal(returnTo, origin + '/');
      await visitor.locator('input[type="password"]:visible').first().waitFor();
      await visitor.close();
      step = 'crear mesa';
      await owner.getByLabel('Nombre de la mesa').fill(name);
      await owner.getByLabel('Participantes, uno por línea').fill('Ada ficticia\nSol ficticio');
      const result = owner.waitForResponse(
        (r) => r.url() === origin + '/api/sessions' && r.request().method() === 'POST',
      );
      await owner.getByRole('button', { name: 'Crear mesa' }).click();
      const created = await result;
      assert.equal(created.status(), 201);
      sessionId = (await created.json()).sessionId;
      assert.match(sessionId, /^[a-f0-9-]{36}$/);
      await owner.getByText('Conexión en vivo', { exact: true }).waitFor();
      step = 'compartir invitación y admitir invitado';
      await owner.getByRole('button', { name: 'Crear invitación' }).click();
      const link = await owner.getByLabel('Enlace de invitación').inputValue();
      assert.equal(new URL(link).origin, origin);
      collect(
        'INVITATION#',
        'JOIN',
        new URLSearchParams(new URL(link).hash.slice(1)).get('invitacion'),
      );
      const player = await guest.newPage();
      player.setDefaultTimeout(45000);
      player.on('response', recordTicket);
      await player.goto(link);
      await player.getByRole('button', { name: 'Aceptar invitación' }).click();
      await player.getByText('Conexión en vivo', { exact: true }).waitFor();
      assert.equal(await player.getByRole('button', { name: 'Avanzar turno' }).count(), 0);
      assert.equal(await player.evaluate(() => location.hash), '');
      step = 'confirmar avance y publicarlo';
      await owner.getByRole('button', { name: 'Avanzar turno' }).click();
      await player.getByRole('heading', { name: 'Sol ficticio', exact: true }).waitFor();
      step = 'reconectar con ticket nuevo';
      const resume = player.waitForResponse((r) => r.url() === origin + '/api/join/resume');
      await player.reload();
      assert.equal((await resume).status(), 200);
      await player.getByText('Conexión en vivo', { exact: true }).waitFor();
      await player.getByRole('heading', { name: 'Sol ficticio', exact: true }).waitFor();
      step = 'renovar acceso del anfitrión y volver al primer turno';
      // Expire the local memo, leaving the real Cognito token unchanged on the wire.
      await owner.evaluate(() => {
        const t = JSON.parse(sessionStorage.getItem('rondamesa.host'));
        t.expires = 0;
        sessionStorage.setItem('rondamesa.host', JSON.stringify(t));
      });
      const refresh = owner.waitForResponse((r) => new URL(r.url()).pathname === '/oauth2/token');
      await owner.getByRole('button', { name: 'Avanzar turno' }).click();
      assert.equal((await refresh).status(), 200);
      await player.getByRole('heading', { name: 'Ada ficticia', exact: true }).waitFor();
      await player.getByText('Ronda 2', { exact: true }).waitFor();
      step = 'cerrar y revocar reconexiones';
      owner.once('dialog', (d) => d.accept());
      await owner.getByRole('button', { name: 'Cerrar mesa', exact: true }).click();
      await owner.getByText('Sesión cerrada', { exact: true }).waitFor();
      await player.getByText('Sesión cerrada', { exact: true }).waitFor();
      const denied = player.waitForResponse((r) => r.url() === origin + '/api/join/resume');
      await player.reload();
      assert.ok([403, 409, 410].includes((await denied).status()));
      console.log(
        stage +
          ': registro público con retorno, PKCE, ingreso, acciones por rol, avance y ronda 2, difusión, reconexión, refresh y cierre aprobados.',
      );
    } catch (e) {
      throw new Error(step + ' / ' + cleanError(e));
    } finally {
      if (sessionId) cleanupFixture(stage, sessionId, host, name, aux);
    }
  });
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    await acceptance(process.argv[2]);
  } catch (e) {
    console.error(cleanError(e));
    process.exitCode = 1;
  }
}
