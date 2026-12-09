import assert from 'node:assert/strict';
import { SAMPLE_MERCHANT_QRIS } from '../services/qrisEngine';
import type { SavedQrisAccount } from '../types';

// Install deterministic localStorage shim BEFORE importing storage.ts
const backingStore = new Map<string, string>();
(globalThis as any).localStorage = {
  getItem: (k: string) => (backingStore.has(k) ? backingStore.get(k)! : null),
  setItem: (k: string, v: string) => {
    backingStore.set(k, String(v));
  },
  removeItem: (k: string) => {
    backingStore.delete(k);
  },
  clear: () => {
    backingStore.clear();
  },
};

async function runQrisCrossDeviceSyncTests() {
  const {
    mergeQrisCatalogEntries,
    compactQrisCatalogForCloudSync,
    normalizeQrisCatalogEntry,
    StorageService,
  } = await import('../services/storage');

  console.log('=== QRIS CATALOG CROSS-DEVICE SYNC TEST SUITE ===');

  // 1. Add on iPad -> Pull on iPhone
  {
    const ipadEntry = normalizeQrisCatalogEntry({
      id: 'qris_ipad_1',
      name: 'QRIS Toko iPad',
      payload: SAMPLE_MERCHANT_QRIS,
      merchantName: 'Kopi iPad',
      isDefault: true,
      isActive: true,
      createdAt: 1000,
      updatedAt: 1000,
      revision: 1,
      updatedByDevice: 'ipad_1',
    })!;
    const iphoneMerged = mergeQrisCatalogEntries([], [ipadEntry]);
    assert.equal(iphoneMerged.length, 1);
    assert.equal(iphoneMerged[0].id, 'qris_ipad_1');
    assert.equal(iphoneMerged[0].name, 'QRIS Toko iPad');
    assert.equal(iphoneMerged[0].isDefault, true);
    assert.equal(iphoneMerged[0].isActive, true);
    console.log('✓ 1. iPad -> Cloud -> iPhone initial add synced cleanly');
  }

  // 2. Concurrent offline add on both iPad and iPhone preserves union
  {
    const ipadLocal = normalizeQrisCatalogEntry({
      id: 'qris_ipad_only',
      name: 'QRIS iPad',
      payload: SAMPLE_MERCHANT_QRIS,
      merchantName: 'Merchant A',
      isDefault: true,
      createdAt: 2000,
      updatedAt: 2000,
      revision: 1,
    })!;
    const iphoneCloud = normalizeQrisCatalogEntry({
      id: 'qris_iphone_only',
      name: 'QRIS iPhone',
      payload: SAMPLE_MERCHANT_QRIS,
      merchantName: 'Merchant B',
      isDefault: true,
      createdAt: 3000,
      updatedAt: 3000,
      revision: 1,
    })!;
    const merged = mergeQrisCatalogEntries([ipadLocal], [iphoneCloud]);
    assert.equal(merged.length, 2, 'Concurrent add union must keep both QRIS entries');
    const defaults = merged.filter((q) => q.isDefault);
    assert.equal(defaults.length, 1, 'Exactly one default QRIS after merge');
    assert.equal(defaults[0].id, 'qris_iphone_only', 'Newer default wins cleanly');
    console.log('✓ 2. Concurrent offline additions merge without data loss or duplicate defaults');
  }

  // 3. Edit name & payload resolves cleanly by (updatedAt, revision) without duplicating ID
  {
    const olderLocal = normalizeQrisCatalogEntry({
      id: 'qris_cafe',
      name: 'QRIS Lama',
      payload: SAMPLE_MERCHANT_QRIS,
      merchantName: 'Cafe Old',
      isDefault: true,
      createdAt: 1000,
      updatedAt: 1000,
      revision: 1,
    })!;
    const newerCloud = normalizeQrisCatalogEntry({
      id: 'qris_cafe',
      name: 'QRIS Baru Updated',
      payload: SAMPLE_MERCHANT_QRIS,
      merchantName: 'Cafe New',
      isDefault: true,
      createdAt: 1000,
      updatedAt: 5000,
      revision: 2,
    })!;
    const merged = mergeQrisCatalogEntries([olderLocal], [newerCloud]);
    assert.equal(merged.length, 1);
    assert.equal(merged[0].name, 'QRIS Baru Updated');
    assert.equal(merged[0].revision, 2);
    console.log('✓ 3. Newer edit wins deterministically without duplicating entry ID');
  }

  // 4. Activate / Deactivate toggle propagates across devices
  {
    const activeLocal = normalizeQrisCatalogEntry({
      id: 'qris_toggle',
      name: 'QRIS Cabang 2',
      payload: SAMPLE_MERCHANT_QRIS,
      merchantName: 'Cabang 2',
      isDefault: true,
      isActive: true,
      createdAt: 1000,
      updatedAt: 1000,
      revision: 1,
    })!;
    const deactivatedCloud = normalizeQrisCatalogEntry({
      id: 'qris_toggle',
      name: 'QRIS Cabang 2',
      payload: SAMPLE_MERCHANT_QRIS,
      merchantName: 'Cabang 2',
      isDefault: false,
      isActive: false,
      createdAt: 1000,
      updatedAt: 2500,
      revision: 2,
    })!;
    const mergedOff = mergeQrisCatalogEntries([activeLocal], [deactivatedCloud]);
    assert.equal(mergedOff[0].isActive, false, 'Deactivation from another device must stick');
    assert.equal(mergedOff[0].isDefault, false, 'Inactive QRIS cannot remain default');

    const reactivatedCloud = normalizeQrisCatalogEntry({
      ...deactivatedCloud,
      isActive: true,
      isDefault: true,
      updatedAt: 4000,
      revision: 3,
    })!;
    const mergedOn = mergeQrisCatalogEntries(mergedOff, [reactivatedCloud]);
    assert.equal(mergedOn[0].isActive, true);
    assert.equal(mergedOn[0].isDefault, true);
    console.log('✓ 4. Activate / Deactivate status toggles propagate reliably');
  }

  // 5. Delete tombstone propagates across devices and never resurrects DEFAULT_QRIS
  {
    backingStore.clear();
    StorageService.saveUserProfile({ uid: 'owner_test_1', email: 'owner@test.com', displayName: 'Owner' });

    const added = StorageService.addQrisAccount({
      name: 'QRIS Hapus Test',
      payload: SAMPLE_MERCHANT_QRIS,
      merchantName: 'Toko Hapus',
      isDefault: true,
      isActive: true,
    });
    assert.equal(StorageService.getQrisCatalog().length, 1);

    // Delete on Device A -> creates tombstone
    StorageService.deleteQrisAccount(added.id);
    assert.equal(StorageService.getQrisCatalog().length, 0, 'Active catalog must be empty after delete');
    const syncList = StorageService.getQrisCatalogForCloudSync();
    assert.equal(syncList.length, 1, 'Tombstone must be preserved for cloud propagation');
    assert.equal(syncList[0].isDeleted, true);

    // Simulate Device B having old non-deleted copy locally, then receiving Device A cloud snapshot with tombstone
    const staleDeviceBCopy: SavedQrisAccount = {
      ...added,
      isDeleted: false,
      isActive: true,
      isDefault: true,
      updatedAt: (added.updatedAt || 1) - 1,
      revision: 1,
    };
    const mergedDeviceB = mergeQrisCatalogEntries([staleDeviceBCopy], syncList);
    assert.equal(mergedDeviceB.filter((q) => !q.isDeleted).length, 0, 'Device B must respect newer tombstone');

    // Simulate legacy DEFAULT_QRIS resurrection guard when catalog was explicitly initialized as empty
    const deletedOnlySnapshot = {
      qrisAccounts: syncList,
      defaultQrisPayload: '',
      defaultQrisMerchantName: '',
      defaultQrisId: null,
    };
    StorageService.applyCloudSettingsSnapshot(deletedOnlySnapshot);
    assert.equal(StorageService.getQrisCatalog().length, 0, 'Deleted catalog must stay empty after cloud apply/reload');
    console.log('✓ 5. Delete tombstones propagate cleanly and block legacy DEFAULT_QRIS resurrection');
  }

  // 6. Empty cloud snapshot must NEVER wipe valid local QRIS entries
  {
    backingStore.clear();
    StorageService.saveUserProfile({ uid: 'owner_test_2', email: 'owner2@test.com', displayName: 'Owner 2' });
    StorageService.addQrisAccount({
      name: 'QRIS Lokal Aman',
      payload: SAMPLE_MERCHANT_QRIS,
      merchantName: 'Warung Aman',
      isDefault: true,
      isActive: true,
    });
    StorageService.applyCloudSettingsSnapshot({
      qrisAccounts: [],
      bankAccounts: [],
      eWallets: [],
    });
    assert.equal(StorageService.getQrisCatalog().length, 1, 'Empty cloud snapshot must never erase local QRIS');
    console.log('✓ 6. Empty cloud snapshot never erases local QRIS entries');
  }

  // 7. Firestore <= 15 rule compaction keeps all non-deleted items first + newest tombstones
  {
    const many: SavedQrisAccount[] = [];
    for (let i = 0; i < 12; i++) {
      many.push(
        normalizeQrisCatalogEntry({
          id: `active_${i}`,
          name: `Active ${i}`,
          payload: SAMPLE_MERCHANT_QRIS,
          merchantName: `M${i}`,
          createdAt: 100 + i,
          updatedAt: 100 + i,
          isActive: true,
        })!
      );
    }
    for (let j = 0; j < 6; j++) {
      many.push(
        normalizeQrisCatalogEntry({
          id: `deleted_${j}`,
          name: `Deleted ${j}`,
          payload: '',
          merchantName: `D${j}`,
          createdAt: 50 + j,
          updatedAt: 1000 + j * 100,
          deletedAt: 1000 + j * 100,
          isDeleted: true,
        })!
      );
    }
    const compacted = compactQrisCatalogForCloudSync(many, 15);
    assert.equal(compacted.length, 15, 'Compacted list must stay within 15 Firestore rule limit');
    assert.equal(
      compacted.filter((q) => !q.isDeleted).length,
      12,
      'All 12 non-deleted items must be kept'
    );
    const keptDeletedIds = compacted.filter((q) => q.isDeleted).map((q) => q.id);
    assert.deepEqual(
      keptDeletedIds,
      ['deleted_5', 'deleted_4', 'deleted_3'],
      'Remaining slots keep newest delete tombstones'
    );
    console.log('✓ 7. Firestore <= 15 compaction preserves all non-deleted entries + newest tombstones');
  }

  // 8. Existing session explicit QRIS selection survives global deactivation cleanly
  {
    backingStore.clear();
    StorageService.saveUserProfile({ uid: 'owner_test_3', email: 'owner3@test.com', displayName: 'Owner 3' });
    const q1 = StorageService.addQrisAccount({
      name: 'QRIS Utama',
      payload: SAMPLE_MERCHANT_QRIS,
      merchantName: 'Main',
      isDefault: true,
      isActive: true,
    });
    const q2 = StorageService.addQrisAccount({
      name: 'QRIS Event',
      payload: SAMPLE_MERCHANT_QRIS,
      merchantName: 'Event',
      isDefault: false,
      isActive: true,
    });
    StorageService.toggleQrisAccountActive(q2.id, false);
    assert.equal(StorageService.getQrisAccounts().length, 1, 'New sessions only list active QRIS');
    assert.equal(StorageService.getQrisCatalog().length, 2, 'Catalog preserves inactive QRIS');

    const resolvedExisting = StorageService.resolveSessionPaymentMethods({
      selectedQrisId: q2.id,
      selectedQrisIds: [q2.id],
      includeQris: true,
    });
    assert.equal(resolvedExisting.activeQrisAccounts.length, 1);
    assert.equal(resolvedExisting.activeQrisAccounts[0].id, q2.id);
    assert.equal(resolvedExisting.qrisAccount?.id, q2.id);

    const resolvedDefault = StorageService.resolveSessionPaymentMethods({});
    assert.equal(resolvedDefault.qrisAccount?.id, q1.id);
    console.log('✓ 8. Global active/inactive toggle isolates new sessions while preserving existing hubs');
  }

  // 9. Honest syncUserSettingsToCloud failure/signed-out status
  {
    backingStore.clear();
    StorageService.onUserLogout();
    const res = await StorageService.syncUserSettingsToCloud({ immediate: true });
    assert.equal(res.synced, false);
    assert.equal(res.reason, 'not_logged_in');
    console.log('✓ 9. syncUserSettingsToCloud honestly reports not_logged_in when guest');
  }

  console.log('ALL QRIS CROSS-DEVICE SYNC TESTS PASSED.');
}

runQrisCrossDeviceSyncTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
