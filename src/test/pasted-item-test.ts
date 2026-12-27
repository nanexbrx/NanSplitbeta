import assert from 'node:assert/strict';
import { parsePastedItem } from '../utils/pastedItem';

const cases: Array<[string, string, number, number]> = [
  ['Nasi Goreng 35000', 'Nasi Goreng', 1, 35000],
  ['Es Teh 8000 x 2', 'Es Teh', 2, 8000],
  ['Es Teh 2x 8000', 'Es Teh', 2, 8000],
  ['Nasi Putih 6.000 x 2', 'Nasi Putih', 2, 6000],
  ['Ayam Geprek Sambal Matah Rp28.000', 'Ayam Geprek Sambal Matah', 1, 28000],
  ['Kopi Rp 25,000 x3', 'Kopi', 3, 25000],
  ['Paket 2 orang 90000', 'Paket 2 orang', 1, 90000],
  ['2x Es Teh 16000', '2x Es Teh', 1, 16000],
  ['Burger 45000', 'Burger', 1, 45000],
];
for (const [line, name, quantity, unitPrice] of cases) {
  assert.deepEqual(parsePastedItem(line), { name, quantity, unitPrice }, line);
}
assert.equal(parsePastedItem('Terima kasih'), null);
assert.equal(parsePastedItem('Es Teh 0'), null);
console.log(`PASS ${cases.length + 2} baris teks pesanan`);
