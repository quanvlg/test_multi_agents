/**
 * Nhánh chưa hiện thực. Phải fail closed (AGENTS.md AG-05): không bao giờ trả giá trị giả
 * để một kiểm tra bảo mật trông như đã pass.
 */
export class NotImplementedError extends Error {
  constructor(what: string) {
    super(`NotImplemented: ${what}`);
    this.name = 'NotImplementedError';
  }
}
