import { Request, Response, NextFunction } from 'express';
import { ZodSchema } from 'zod';

export function validate(schema: ZodSchema) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const result = schema.safeParse(req.body);
    if (result.success) {
      req.body = result.data;
      return next();
    }

    const firstError = result.error.errors[0];
    const message = firstError?.message ?? 'Validation failed';
    const field = firstError?.path[0];
    res.locals.errorMessage = field ? `[${field}] ${message}` : message;
    res.status(400).json({
      success: false,
      message,
      field: field ?? undefined,
    });
  };
}
