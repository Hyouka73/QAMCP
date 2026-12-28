import { createHash, generateKeyPairSync, sign } from 'node:crypto';

const der = (tag: number, ...content: Buffer[]) => {
  const body = Buffer.concat(content);
  const size = body.length < 128 ? [body.length] : body.length < 256 ? [0x81, body.length] : [0x82, body.length >> 8, body.length & 255];
  return Buffer.concat([Buffer.from([tag, ...size]), body]);
};
const hex = (text: string) => Buffer.from(text, 'hex');
const ECDSA_SHA256 = der(0x30, hex('06082a8648ce3d040302'));
const time = (at: number) => der(0x17, Buffer.from(`${new Date(at).toISOString().replace(/\D/g, '').slice(2, 14)}Z`));

/** Certificado de usar y tirar para un nombre inventado. Se crea en cada prueba, así que no hay ninguna clave guardada. */
export function testCertificate(name: string, days = 1) {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const spki = publicKey.export({ type: 'spki', format: 'der' });
  const subject = der(0x30, der(0x31, der(0x30, hex('0603550403'), der(0x0c, Buffer.from(name)))));
  const extension = (id: string, value: Buffer) => der(0x30, hex(id), der(0x04, value));
  const day = 86_400_000;
  const body = der(0x30, hex('a003020102'), der(0x02, hex('01')), ECDSA_SHA256, subject, der(0x30, time(Date.now() - 2 * day), time(Date.now() + days * day)), subject, spki,
    der(0xa3, der(0x30, extension('0603551d11', der(0x30, der(0x82, Buffer.from(name)))), extension('0603551d13', der(0x30, hex('0101ff'))))));
  const certificate = der(0x30, body, ECDSA_SHA256, der(0x03, hex('00'), sign('sha256', body, privateKey)));
  return { key: privateKey.export({ type: 'pkcs8', format: 'pem' }), cert: `-----BEGIN CERTIFICATE-----\n${certificate.toString('base64').replace(/.{64}/g, '$&\n')}\n-----END CERTIFICATE-----\n`,
    pin: createHash('sha256').update(spki).digest('base64') };
}
