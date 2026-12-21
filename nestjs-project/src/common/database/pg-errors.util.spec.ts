import { QueryFailedError } from 'typeorm';
import { isPgUniqueViolationOnColumn } from './pg-errors.util';

function queryError(driverError: object): QueryFailedError {
  return new QueryFailedError(
    'INSERT',
    [],
    Object.assign(new Error(), driverError),
  );
}

describe('isPgUniqueViolationOnColumn', () => {
  it('should match a unique violation that names the column', () => {
    const error = queryError({
      code: '23505',
      detail: 'Key (public_id)=(x) already exists.',
    });

    expect(isPgUniqueViolationOnColumn(error, 'public_id')).toBe(true);
  });

  it('should not match another column', () => {
    const error = queryError({
      code: '23505',
      detail: 'Key (id)=(x) already exists.',
    });

    expect(isPgUniqueViolationOnColumn(error, 'public_id')).toBe(false);
  });

  it('should not match another error code', () => {
    const error = queryError({ code: '23503', detail: 'Key (public_id)' });

    expect(isPgUniqueViolationOnColumn(error, 'public_id')).toBe(false);
  });

  it('should not match errors that are not QueryFailedError', () => {
    expect(isPgUniqueViolationOnColumn(new Error('x'), 'public_id')).toBe(
      false,
    );
    expect(isPgUniqueViolationOnColumn(undefined, 'public_id')).toBe(false);
  });
});
