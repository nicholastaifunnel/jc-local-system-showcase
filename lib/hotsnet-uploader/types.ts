export type UploaderItemStatus =
  | 'PENDING'
  | 'MATCHED'
  | 'UPLOADING'
  | 'SUCCESS'
  | 'SAVED_UNVERIFIED'
  | 'MANUALLY_CONFIRMED_SUCCESS'
  | 'DEFERRED_MISSING_IMAGE'
  | 'DEFERRED_INVALID_IMAGE'
  | 'DEFERRED_IMAGE_OPTIMIZATION'
  | 'BLOCKED'
  | 'SKIPPED'
  | 'SKIPPED_EXISTING_SUCCESS'
  | 'FAILED'
  | 'FAILED_MANUAL';

export interface ExportRunOption {
  exportRunId: number;
  shipmentId: number;
  shipmentNo: string;
  exportedAt: string;
  itemCount: number;
  excelExists: boolean;
  zipExists: boolean;
  summaryExists: boolean;
  artifactReady: boolean;
}

export interface PreparedManifestItem {
  productCode: string;
  productName?: string;
  imagePath: string;
  status: UploaderItemStatus;
  preflightStatus?: 'READY' | 'MISSING_IMAGE' | 'IMAGE_OPTIMIZATION_DEFERRED' | 'INVALID_IMAGE' | 'BLOCKED';
  errorMessage: string;
  exportRunId: number;
  sourceArtifact: string;
  sourceImageEntry: string;
  exportImageSha256?: string;
  exportImagePolicyVersion?: string;
}

export interface PreflightSummary {
  total: number;
  uploadable: number;
  missingImage: number;
  duplicateProductCode: number;
  invalidFormat: number;
  invalidProductCode: number;
  multipleImages: number;
  totalItems: number;
  readyItems: number;
  missingImageItems: number;
  invalidImageItems?: number;
  imageOptimizationDeferredItems: number;
  blockedItems: number;
}

export interface PrepareDocument {
  schemaVersion: 1 | 2;
  prepareId: string;
  state: 'READY' | 'FAILED';
  createdAt: string;
  exportRunId: number;
  shipmentNo: string;
  exportedAt: string;
  manifestPath: string;
  artifactPaths: { excel: string; zip: string; summary: string };
  artifactHashes: { excelSha256: string; zipSha256: string; summarySha256: string; snapshotSha256: string };
  preflight: PreflightSummary;
  items: PreparedManifestItem[];
  errorMessage?: string;
}

export type LargeJobStatus =
  | 'PREPARED'
  | 'STARTING'
  | 'WAITING_CONFIRMATION'
  | 'WAITING_FOR_LOGIN'
  | 'RUNNING'
  | 'PAUSED'
  | 'NEEDS_ATTENTION'
  | 'STOP_REQUESTED'
  | 'STOPPED'
  | 'INTERRUPTED'
  | 'COMPLETED'
  | 'COMPLETED_WITH_ATTENTION'
  | 'FAILED_FATAL'
  | 'FAILED_BEFORE_WRITE';

export interface LargeJobChildBatch {
  batchId: string;
  batchNumber: number;
  state: string;
  productCodes: string[];
  itemCount: number;
  runId: string;
  manifestPath: string;
  recordPath: string;
  completedCount: number;
  successCount: number;
  failedCount: number;
  savedUnverifiedCount: number;
  skippedCount: number;
  startedAt?: string;
  finishedAt?: string;
  checkpointAt?: string;
  durationMs?: number;
}

export interface LargeJobMetrics {
  elapsedMs: number;
  averageItemMs: number;
  averageBatchMs: number;
  estimatedRemainingMs: number;
  totalNavigationTimeouts: number;
  totalCdnRetries: number;
  loginWaitCount: number;
  runtimeBytes: number;
  maxObservedPageCount: number;
}

export interface LargeJobBrowserCheckpoint {
  batchNumber: number;
  recordedAt: string;
  browserConnected: boolean;
  contextUsable: boolean;
  pageCount: number;
  currentUrl: string;
  loginStatus: 'AUTHENTICATED' | 'WAITING_FOR_LOGIN' | 'UNKNOWN';
}

export interface LargeJobDocument {
  schemaVersion: 1 | 2 | 3;
  largeJobId: string;
  prepareId: string;
  dryRunId?: string;
  validationMode?: 'legacy-dry-run' | 'inline-exact-match';
  idempotencyHash?: string;
  preparedSourceHashes?: {
    prepareSha256: string;
    manifestSha256: string;
    imageSha256ByCode: Record<string, string>;
  };
  exportRunId: number;
  createdAt: string;
  updatedAt: string;
  startedAt?: string;
  finishedAt?: string;
  pid: number | null;
  totalItems: number;
  childBatchCount: number;
  currentChildBatch: number;
  currentProductCode: string;
  completedCount: number;
  successCount: number;
  failedCount: number;
  savedUnverifiedCount: number;
  skippedCount: number;
  stopRequested: boolean;
  state: LargeJobStatus;
  pauseReason: string;
  childRunIds: string[];
  sourceArtifactHashes: PrepareDocument['artifactHashes'];
  selectedProductCodes: string[];
  batchPlan: LargeJobChildBatch[];
  maxItems?: number;
  childBatchSize?: number;
  maxChildBatches?: number;
  batchPlanPath?: string;
  batchPlanSha256?: string;
  metrics?: LargeJobMetrics;
  browserCheckpoints?: LargeJobBrowserCheckpoint[];
  prepareSummary?: PreflightSummary;
  deferredMissingImages?: Array<{ productCode: string; productName: string; reason: string }>;
  deferredImageOptimization?: Array<{ productCode: string; productName: string; reason: string }>;
  /** New jobs use best-effort-continue; historical jobs omit this and keep pause-on-unverified. */
  itemFailurePolicy?: 'pause-on-unverified' | 'best-effort-continue';
  manualAttentionCount?: number;
  manualAttentionJsonPath?: string;
  manualAttentionCsvPath?: string;
}
