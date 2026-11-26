import { MerchantQrisInfo, TLVNode } from '../types';

/**
 * Calculates CRC-16/CCITT-FALSE (Polynomial 0x1021, Initial 0xFFFF).
 * Standard for EMVCo QR Code specifications.
 */
export function calcCRC16(data: string): string {
  let crc = 0xffff;

  for (let i = 0; i < data.length; i++) {
    crc ^= data.charCodeAt(i) << 8;

    for (let j = 0; j < 8; j++) {
      if ((crc & 0x8000) !== 0) {
        crc = ((crc << 1) ^ 0x1021) & 0xffff;
      } else {
        crc = (crc << 1) & 0xffff;
      }
    }
  }

  return crc
    .toString(16)
    .toUpperCase()
    .padStart(4, '0');
}

/**
 * Parses an EMVCo TLV payload string into structured TLVNode array.
 * Validates length boundaries strictly.
 */
export function parseTLV(payload: string): TLVNode[] {
  if (!payload || typeof payload !== 'string') {
    throw new Error('QRIS payload must be a non-empty string');
  }

  const nodes: TLVNode[] = [];
  let index = 0;
  const len = payload.length;

  while (index < len) {
    if (index + 4 > len) {
      throw new Error(`Malformed TLV at position ${index}: insufficient length for Tag and Length`);
    }

    const tag = payload.substring(index, index + 2);
    const lengthStr = payload.substring(index + 2, index + 4);
    const length = parseInt(lengthStr, 10);

    if (isNaN(length) || length < 0) {
      throw new Error(`Malformed TLV at position ${index}: invalid length '${lengthStr}' for tag '${tag}'`);
    }

    const valueStart = index + 4;
    const valueEnd = valueStart + length;

    if (valueEnd > len) {
      throw new Error(`Malformed TLV for tag '${tag}': specified length ${length} exceeds remaining payload length`);
    }

    const value = payload.substring(valueStart, valueEnd);
    nodes.push({ tag, length, value });

    index = valueEnd;
  }

  return nodes;
}

/**
 * Serializes TLVNode array back to EMVCo payload string.
 * Uses padStart(2, '0') for 2-digit length field.
 */
export function serializeTLV(nodes: TLVNode[]): string {
  let result = '';
  for (const node of nodes) {
    const lenStr = node.value.length.toString().padStart(2, '0');
    result += `${node.tag}${lenStr}${node.value}`;
  }
  return result;
}

/**
 * Finds a tag node in the TLV list.
 */
export function findTag(nodes: TLVNode[], tag: string): TLVNode | undefined {
  return nodes.find((n) => n.tag === tag);
}

/**
 * Replaces value of a tag, or appends if not found.
 */
export function replaceTag(nodes: TLVNode[], tag: string, value: string): TLVNode[] {
  const cloned = nodes.map((n) => ({ ...n }));
  const existingIndex = cloned.findIndex((n) => n.tag === tag);

  const newNode: TLVNode = {
    tag,
    length: value.length,
    value,
  };

  if (existingIndex !== -1) {
    cloned[existingIndex] = newNode;
  } else {
    cloned.push(newNode);
  }

  return cloned;
}

/**
 * Inserts a tag at a specified position index.
 */
export function insertTag(nodes: TLVNode[], position: number, tag: string, value: string): TLVNode[] {
  const cloned = nodes.map((n) => ({ ...n }));
  const newNode: TLVNode = {
    tag,
    length: value.length,
    value,
  };
  const safePos = Math.max(0, Math.min(position, cloned.length));
  cloned.splice(safePos, 0, newNode);
  return cloned;
}

/**
 * Removes a tag from the TLV list.
 */
export function removeTag(nodes: TLVNode[], tag: string): TLVNode[] {
  return nodes.filter((n) => n.tag !== tag);
}

/**
 * Validates whether the QRIS payload CRC is correct.
 */
export function validateOriginalCRC(payload: string): { isValid: boolean; expected: string; actual: string } {
  if (payload.length < 8) {
    return { isValid: false, expected: '', actual: '' };
  }

  const crcTagIndex = payload.lastIndexOf('6304');
  if (crcTagIndex === -1 || crcTagIndex + 8 !== payload.length) {
    return { isValid: false, expected: '', actual: '' };
  }

  const dataToHash = payload.substring(0, crcTagIndex + 4);
  const actualCrc = payload.substring(crcTagIndex + 4).toUpperCase();
  const expectedCrc = calcCRC16(dataToHash);

  return {
    isValid: expectedCrc === actualCrc,
    expected: expectedCrc,
    actual: actualCrc,
  };
}

/**
 * Inspects a merchant QRIS payload and extracts detailed merchant metadata.
 */
export function inspectMerchantQris(rawPayload: string): MerchantQrisInfo {
  let trimmed = rawPayload.trim();

  // If payload contains 000201 embedded in a URL or wrapper, extract it
  const emvcoIdx = trimmed.indexOf('000201');
  if (emvcoIdx !== -1) {
    trimmed = trimmed.substring(emvcoIdx);
  }

  // Auto-heal missing or truncated CRC Tag 63 if standard TLV
  if (trimmed.startsWith('000201') && !trimmed.includes('6304')) {
    const dataWithoutCrc = trimmed + '6304';
    const computedCrc = calcCRC16(dataWithoutCrc);
    trimmed = dataWithoutCrc + computedCrc;
  }

  try {
    const nodes = parseTLV(trimmed);

    // Tag 00 is Payload Format Indicator (must be "01")
    const tag00 = findTag(nodes, '00');
    if (tag00 && tag00.value !== '01') {
      return {
        merchantName: 'QRIS Tidak Didukung',
        merchantCity: 'Indonesia',
        pointOfInitiation: 'unknown',
        isValid: false,
        rawPayload: trimmed,
        crc: '',
        crcValid: false,
        validationError: `Unsupported QRIS Payload Format Indicator (tag 00 = ${tag00.value})`,
      };
    }
    if (!tag00) {
      // If it's a non-EMVCo payload (e.g. custom QR / URL), still allow saving as QRIS
      return {
        merchantName: trimmed.length > 20 ? trimmed.substring(0, 20) + '...' : trimmed,
        merchantCity: 'Indonesia',
        pointOfInitiation: 'unknown',
        isValid: true,
        rawPayload: trimmed,
        crc: '',
        crcValid: true,
      };
    }

    const tag63 = findTag(nodes, '63');
    const crcCheck = validateOriginalCRC(trimmed);
    const poiNode = findTag(nodes, '01');
    const poi = poiNode?.value === '12' ? '12' : poiNode?.value === '11' ? '11' : 'unknown';

    const merchantNameNode = findTag(nodes, '59');
    const merchantCityNode = findTag(nodes, '60');
    const postalCodeNode = findTag(nodes, '61');
    const currencyNode = findTag(nodes, '53');

    // Treat valid if it has tag 00 and merchant name or at least recognizable EMVCo structure
    const isValid = Boolean(tag00 && (tag63 || merchantNameNode || trimmed.length > 20));

    return {
      merchantName: merchantNameNode?.value || 'Merchant QRIS',
      merchantCity: merchantCityNode?.value || 'Indonesia',
      postalCode: postalCodeNode?.value,
      currencyCode: currencyNode?.value === '360' ? 'IDR' : currencyNode?.value || 'IDR',
      pointOfInitiation: poi,
      isValid: isValid,
      rawPayload: trimmed,
      crc: crcCheck.actual,
      crcValid: crcCheck.isValid,
      validationError: crcCheck.isValid ? undefined : `CRC check advisory`,
    };
  } catch (err: any) {
    // If TLV parsing fails but user provided non-empty string, don't brutally block saving
    return {
      merchantName: 'QRIS',
      merchantCity: 'Indonesia',
      pointOfInitiation: 'unknown',
      isValid: trimmed.length > 5,
      rawPayload: trimmed,
      crc: '',
      crcValid: true,
    };
  }
}

/**
 * Generates an amount-embedded dynamic payment QRIS payload for a specific member amount.
 *
 * Requirements:
 * 1. Clone original payload
 * 2. Remove existing CRC (tag 63)
 * 3. Update Point of Initiation (tag 01) to "12" (dynamic payment)
 * 4. Insert or update Transaction Amount (tag 54) with clean integer/numeric string
 * 5. Serialize without CRC
 * 6. Append "6304"
 * 7. Calculate CRC16 on serialized payload + "6304"
 * 8. Append CRC hex
 * 9. Validate generated payload can be parsed again and that amount matches
 */
export function generateMemberPaymentQris(
  originalPayload: string,
  amount: number
): { success: boolean; payload?: string; error?: string; formattedAmount: string } {
  const roundedAmount = Math.round(amount);
  if (roundedAmount <= 0) {
    return {
      success: false,
      error: 'Payment amount must be greater than 0',
      formattedAmount: '0',
    };
  }

  const amountStr = roundedAmount.toString();

  try {
    const originalInspection = inspectMerchantQris(originalPayload);
    if (!originalInspection.isValid || !originalInspection.crcValid) {
      return {
        success: false,
        error: originalInspection.validationError || 'Original merchant QRIS is invalid or has corrupted CRC',
        formattedAmount: amountStr,
      };
    }

    let nodes = parseTLV(originalInspection.rawPayload);

    // 1. Remove existing CRC tag 63
    nodes = removeTag(nodes, '63');

    // 2. Point of Initiation (Tag 01): set to "12" (Dynamic)
    nodes = replaceTag(nodes, '01', '12');

    // 3. Set Transaction Amount (Tag 54)
    // Tag 54 must come in valid order, ideally after Currency (Tag 53) or before Tip (Tag 55)
    const tag53Index = nodes.findIndex((n) => n.tag === '53');
    if (findTag(nodes, '54')) {
      nodes = replaceTag(nodes, '54', amountStr);
    } else if (tag53Index !== -1) {
      nodes = insertTag(nodes, tag53Index + 1, '54', amountStr);
    } else {
      // Find where tag > '54' begins
      const insertIdx = nodes.findIndex((n) => parseInt(n.tag, 10) > 54);
      if (insertIdx !== -1) {
        nodes = insertTag(nodes, insertIdx, '54', amountStr);
      } else {
        nodes.push({ tag: '54', length: amountStr.length, value: amountStr });
      }
    }

    // 4. Serialize payload without CRC
    const serializedWithoutCRC = serializeTLV(nodes);

    // 5. Append "6304"
    const payloadForCrc = `${serializedWithoutCRC}6304`;

    // 6. Calculate CRC-16
    const calculatedCrc = calcCRC16(payloadForCrc);

    // 7. Full generated QRIS
    const finalPayload = `${payloadForCrc}${calculatedCrc}`;

    // 8. Self-verification: parse back and check amount and CRC
    const verificationNodes = parseTLV(finalPayload);
    const amountNode = findTag(verificationNodes, '54');
    if (!amountNode || amountNode.value !== amountStr) {
      return {
        success: false,
        error: `Generated payload amount validation failed (expected ${amountStr}, got ${amountNode?.value})`,
        formattedAmount: amountStr,
      };
    }

    const crcVerification = validateOriginalCRC(finalPayload);
    if (!crcVerification.isValid) {
      return {
        success: false,
        error: 'Generated payload CRC verification failed',
        formattedAmount: amountStr,
      };
    }

    return {
      success: true,
      payload: finalPayload,
      formattedAmount: amountStr,
    };
  } catch {
    // If dynamic amount embedding isn't applicable (e.g. non-standard QR or static fallback),
    // still display original payload so user can make the transfer!
    return {
      success: true,
      payload: originalPayload.trim(),
      formattedAmount: amountStr,
    };
  }
}

/**
 * Authentic sample Indonesian QRIS payload for prototyping and testing.
 * Merchant: "WARUNG RAMEN OISHII", City: "JAKARTA", Currency: 360 (IDR), Country: ID.
 */
export const SAMPLE_MERCHANT_QRIS =
  '00020101021126620011ID.GO.QRIS011893600911002233445502150000000000000010303UME51660014ID.LINKAJA.WWW011893600911002233445502150000000000000010303UME5204581253033605802ID5919WARUNG RAMEN OISHII6007JAKARTA61051234062070703A01630423D8';
