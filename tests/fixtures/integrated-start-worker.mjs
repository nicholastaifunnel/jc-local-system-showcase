import { startIntegratedLargeJob } from '../../lib/hotsnet-uploader/large-job-process.ts';

const [prepareId, productCode] = process.argv.slice(2);
try {
  const result = startIntegratedLargeJob({
    prepareId,
    productCodes: [productCode],
    importConfirmed: true,
    confirmUpload: 'UPLOAD',
  });
  process.stdout.write(JSON.stringify({ largeJobId: result.largeJobId, recoveredExisting: result.recoveredExisting }));
} catch (error) {
  process.stderr.write(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
