// Separate SQLite connection for the TEMP-only concurrency regression.
import { closeDb } from '../../lib/db';
import { assignProductToShipmentManually, ManualShipmentAssignmentError } from '../../lib/manual-product-shipment-assignment';

if (!process.env.TEST_DB_PATH || !process.env.TEST_STORAGE_PATH) throw new Error('TEMP test paths required');
try {
  console.log(JSON.stringify(assignProductToShipmentManually(Number(process.argv[2]), Number(process.argv[3]))));
} catch (error) {
  if (!(error instanceof ManualShipmentAssignmentError)) throw error;
  console.log(JSON.stringify({ status: error.code }));
} finally { closeDb(); }
