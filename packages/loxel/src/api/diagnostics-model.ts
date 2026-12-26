export interface TypeScriptDiagnostic {
  /** Relative file path from repo root */
  file: string;
  /** 1-indexed line number */
  line: number;
  /** 1-indexed column number */
  col: number;
  severity: "error" | "warning";
  /** TS error code, e.g. 2307 */
  code: number;
  message: string;
}
