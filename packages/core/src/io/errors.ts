/** An import that cannot go ahead; `code` is an i18n key suffix (`import.error_<code>`). */
export class ImportError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = 'ImportError';
  }
}
