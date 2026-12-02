/** Tool names that change something (send, post, pay, delete…): by the words in their name, so reading never asks. */
export const WRITE_TOKENS = new Set(["SEND", "CREATE", "DELETE", "REMOVE", "UPDATE", "POST", "REPLY", "INSERT", "ADD", "MOVE", "PATCH", "PUT", "UPLOAD", "SHARE", "INVITE", "PAY", "PURCHASE", "BUY", "ARCHIVE", "TRASH", "MODIFY", "SET", "EXECUTE", "RUN", "SUBMIT", "ACCEPT", "DECLINE", "CANCEL", "TRANSFER", "FORWARD", "EDIT", "WRITE", "APPROVE", "PUBLISH", "COMMENT", "BOOK", "ORDER", "REFUND", "CHARGE", "MERGE", "CLOSE", "STAR", "LIKE", "FOLLOW", "MARK", "EMPTY", "REVOKE", "RENAME", "DRAFT"]);
export function isWriteAction(name: string): boolean {
  return String(name).toUpperCase().split(/[^A-Z0-9]+/).some((w) => WRITE_TOKENS.has(w));
}
