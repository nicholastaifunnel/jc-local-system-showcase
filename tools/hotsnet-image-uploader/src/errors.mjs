export class AuthenticationPauseError extends Error {
  constructor(message) {
    super(message);
    this.name = 'AuthenticationPauseError';
  }
}

export class SafetyStopError extends Error {
  constructor(message) {
    super(message);
    this.name = 'SafetyStopError';
  }
}

export class SkipItemError extends Error {
  constructor(message, code = 'SKIPPED') {
    super(message);
    this.name = 'SkipItemError';
    this.code = code;
  }
}

export class SavedUnverifiedError extends Error {
  constructor(message, evidence = {}) {
    super(message);
    this.name = 'SavedUnverifiedError';
    this.evidence = evidence;
  }
}
