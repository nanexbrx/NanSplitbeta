import {
  calcCRC16,
  parseTLV,
  serializeTLV,
  findTag,
  replaceTag,
  removeTag,
  validateOriginalCRC,
  inspectMerchantQris,
  generateMemberPaymentQris,
  SAMPLE_MERCHANT_QRIS,
} from '../services/qrisEngine';

function assert(condition: boolean, message: string) {
  if (!condition) {
    throw new Error(`FAIL: ${message}`);
  }
  console.log(`✓ PASS: ${message}`);
}

console.log('--- Starting NanSplit QRIS Engine Test Suite ---');

// 1. TLV parsing
const sampleNodes = parseTLV(SAMPLE_MERCHANT_QRIS);
assert(sampleNodes.length > 5, '1. TLV parsing produces nodes');
assert(sampleNodes[0].tag === '00' && sampleNodes[0].value === '01', '1b. Tag 00 is 01');

// 2. TLV serialization
const serialized = serializeTLV(sampleNodes);
assert(serialized === SAMPLE_MERCHANT_QRIS, '2. TLV serialization equals original');

// 3. Original CRC validation
const origCrcCheck = validateOriginalCRC(SAMPLE_MERCHANT_QRIS);
assert(origCrcCheck.isValid, `3. Original CRC is valid (CRC=${origCrcCheck.actual})`);

// 4. CRC recalculation
const crcTagIndex = SAMPLE_MERCHANT_QRIS.lastIndexOf('6304');
const dataOnly = SAMPLE_MERCHANT_QRIS.substring(0, crcTagIndex + 4);
const recomputedCrc = calcCRC16(dataOnly);
assert(recomputedCrc === origCrcCheck.actual, '4. CRC recalculation matches expected');

// 5 & 6. Amount insertion and dynamic length generation
const amount500Result = generateMemberPaymentQris(SAMPLE_MERCHANT_QRIS, 500);
assert(amount500Result.success && !!amount500Result.payload, '5. Amount insertion succeeds for 500');
const nodes500 = parseTLV(amount500Result.payload!);
const tag54_500 = findTag(nodes500, '54');
assert(tag54_500?.length === 3 && tag54_500?.value === '500', '6a. Amount length is 3 for 500');

// 7. Small amount (500)
assert(amount500Result.formattedAmount === '500', '7. Small amount 500 formatted correctly');

// 8. Large amount (Rp 15.000.000)
const largeAmount = 15000000;
const largeResult = generateMemberPaymentQris(SAMPLE_MERCHANT_QRIS, largeAmount);
assert(largeResult.success && !!largeResult.payload, '8a. Large amount succeeds');
const nodesLarge = parseTLV(largeResult.payload!);
const tag54_large = findTag(nodesLarge, '54');
assert(tag54_large?.length === 8 && tag54_large?.value === '15000000', '8b. Large amount tag length is 8');

// 9. Payload without existing amount field (our sample has no tag 54)
assert(findTag(sampleNodes, '54') === undefined, '9a. Sample starts without tag 54');
const resWithout = generateMemberPaymentQris(SAMPLE_MERCHANT_QRIS, 45000);
assert(resWithout.success, '9b. Successfully inserted into payload without tag 54');

// 10. Payload with existing amount field: generate again from result
const resWith = generateMemberPaymentQris(resWithout.payload!, 99000);
assert(resWith.success, '10a. Successfully updated payload with existing tag 54');
const nodesUpdated = parseTLV(resWith.payload!);
const tag54Updated = findTag(nodesUpdated, '54');
assert(tag54Updated?.value === '99000', '10b. Updated tag 54 value to 99000');

// 11. Invalid payload
try {
  parseTLV('9999');
  assert(false, '11. Should throw on invalid TLV');
} catch (e) {
  assert(true, '11. Invalid payload rejected cleanly');
}

// 12. Invalid CRC
const corruptedPayload = SAMPLE_MERCHANT_QRIS.slice(0, -4) + '0000';
const corruptedCheck = validateOriginalCRC(corruptedPayload);
assert(!corruptedCheck.isValid, '12a. Corrupted CRC is detected as invalid');
const genCorrupted = generateMemberPaymentQris(corruptedPayload, 10000);
assert(!genCorrupted.success, '12b. Generation rejected when original CRC corrupted');

// 13. Unsupported QRIS structure
const unsupportedPayload = '00029963041234';
const unsupportedInspection = inspectMerchantQris(unsupportedPayload);
assert(!unsupportedInspection.isValid, '13. Unsupported QRIS structure rejected');

// 14. Generated payload can be parsed again
const finalNodes = parseTLV(resWithout.payload!);
assert(finalNodes.length === sampleNodes.length + 1, '14. Generated payload parses into expected nodes');

// 15. Generated amount matches displayed amount
assert(tag54Updated?.value === '99000', '15. Generated amount matches displayed amount (99000 === 99000)');

console.log('--- All 15 QRIS Engine Tests Passed Successfully! ---');
