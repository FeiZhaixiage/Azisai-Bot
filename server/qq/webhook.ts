import { createPrivateKey, createPublicKey, sign, verify, type KeyObject } from 'node:crypto';

// Node 不能直接用裸种子创建 Ed25519 私钥，需要补上固定的 PKCS#8 头
const PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');

/** 官方算法：重复 AppSecret 直到满 32 字节，取前 32 字节作为种子 */
export function deriveKey(secret: string): KeyObject {
  if (!secret) throw new Error('AppSecret 不能为空');
  let seed = secret;
  while (Buffer.byteLength(seed) < 32) seed += seed;
  return createPrivateKey({
    key: Buffer.concat([PKCS8_PREFIX, Buffer.from(seed).subarray(0, 32)]),
    format: 'der',
    type: 'pkcs8',
  });
}

export function verifySignature(secret: string, timestamp: string, body: Buffer, signature: string) {
  if (!timestamp || !/^[0-9a-f]{128}$/i.test(signature)) return false;
  return verify(null, Buffer.concat([Buffer.from(timestamp), body]), createPublicKey(deriveKey(secret)), Buffer.from(signature, 'hex'));
}

/**
 * 回调地址验证（op 13）的应答。
 * 该签名与事件签名使用同一密钥和拼接方式，若对任意内容签名，攻击者就能借此伪造事件；
 * 因此只接受纯字母数字的 plain_token，使其无法构成合法的 JSON 事件体。
 */
export function answerChallenge(secret: string, d: any) {
  const plain = d?.plain_token;
  const ts = d?.event_ts;
  if (typeof plain !== 'string' || typeof ts !== 'string') return null;
  if (!/^[\w-]{1,128}$/.test(plain) || !/^\d{1,16}$/.test(ts)) return null;
  return { plain_token: plain, signature: sign(null, Buffer.from(ts + plain), deriveKey(secret)).toString('hex') };
}
