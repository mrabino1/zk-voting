// NOT FOR PROFIT — civic public good, not a commercial product.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { SEAL_BYTES, fromHex, newSealKeys, open, seal, toHex } from '../seal.js';

const text = (s) => new TextEncoder().encode(s);

test('a box made by another HPKE library opens', async () => {
  // @hpke/core 1.x: DhkemP256HkdfSha256, HkdfSha256, Aes256Gcm. A key for this test only.
  const privateKey = JSON.stringify({
    kty: 'EC',
    crv: 'P-256',
    x: 'rPRbYD4ZXXKrjMVlejeZgOSINWxSrQqxB6DMcCi8T7Q',
    y: 'oycb0ySyJU-zu4WXcL8TPzBWQh5faLlRS2QEhyvkQ7Y',
    d: '3eAEF_PPPyvNCqqRYmuuT2__uLmDh8cCP2qCg-qWigo',
  });
  const box = fromHex(
    '0x04990a423028f5ec6b5da2f8cf2ba09175cd3fc716477cdf7e490465f006a7afdccdd46c18712472554ca3e1a88ef26a0f28895b549180f16fa97bf7eebb5f97362a5e9d1d616d0f5d3ea6e70a8946e8a3e5bb4aaa205a63f6f2d6',
  );
  assert.equal(new TextDecoder().decode(await open(privateKey, box)), 'one ballot');
});

test('only its receiver opens a box, and only as it was', async () => {
  const [mine, other] = [await newSealKeys(), await newSealKeys()];
  const box = await seal(mine.publicKey, text('a ballot'));
  assert.equal(box.length, 8 + SEAL_BYTES);
  assert.equal(new TextDecoder().decode(await open(mine.privateKey, box)), 'a ballot');
  assert.notDeepEqual(await seal(mine.publicKey, text('a ballot')), box, 'no two boxes are alike');
  await assert.rejects(open(other.privateKey, box), /cannot be opened/);
  for (const i of [0, 40, 66, box.length - 1]) {
    const altered = box.slice();
    altered[i] ^= 1;
    await assert.rejects(open(mine.privateKey, altered), /cannot be opened/);
  }
  await assert.rejects(open(mine.privateKey, box.slice(0, 50)), /cannot be opened/);
  await assert.rejects(open(mine.privateKey, box, text('something else')), /cannot be opened/);
});

test('hex', () => {
  assert.equal(toHex(fromHex('0x00ff10')), '0x00ff10');
  for (const bad of ['0x0', '0xzz', 'ü']) assert.throws(() => fromHex(bad), /not hex/);
});
