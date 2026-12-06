export async function runExistingVerification({ verifier, store, items }) {
  await store.updateRun({ state: 'RUNNING', startedAt: new Date().toISOString() });
  let finalState = 'COMPLETED';
  for (const item of items) {
    await store.updateItem(item.productCode, { status: 'VERIFYING' });
    let result;
    try {
      result = await verifier.verifyExisting(item.productCode, item.imagePath);
    } catch (error) {
      result = { status: 'FAILED', errorMessage: error.message };
    }
    await store.updateItem(item.productCode, {
      ...result,
      verifiedAt: new Date().toISOString(),
    });
    if (result.status !== 'PASS') {
      finalState = 'STOPPED_ON_FAILURE';
      break;
    }
  }
  await store.updateRun({ state: finalState, finishedAt: new Date().toISOString() });
  return store.document;
}
