import type { NextFunction, Request, Response } from 'express';
import type { Logger } from '../config/logger.js';
import { AppError } from '../utils/errors.js';

export function createErrorHandler(logger: Logger) {
  return (err: unknown, req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof AppError) {
      res.status(err.statusCode).json({
        error: {
          code: err.code,
          message: err.message,
          ...(err.details !== undefined ? { details: err.details } : {}),
        },
      });
      return;
    }

    // Handle Express body-parser payload too large error
    const maybeErr = err as { type?: string; status?: number; message?: string };
    if (maybeErr?.type === 'entity.too.large' || maybeErr?.status === 413) {
      res.status(413).json({
        error: {
          code: 'PAYLOAD_TOO_LARGE',
          message: 'Request payload exceeds the maximum allowed size.',
        },
      });
      return;
    }

    if (maybeErr?.type === 'entity.parse.failed') {
      res.status(400).json({
        error: {
          code: 'INVALID_JSON',
          message: 'Malformed JSON body.',
        },
      });
      return;
    }

    logger.error({ err, method: req.method, path: req.path }, 'Unhandled server error');
    res.status(500).json({
      error: {
        code: 'INTERNAL_SERVER_ERROR',
        message: 'An unexpected server error occurred.',
      },
    });
  };
}
