// Module augmentation, not a replacement: the import keeps Hono's own exports.
// Hono 5 types `json()` as `unknown` and `queries()` values as possibly
// missing. These handlers were written when `json()` defaulted to `any` and
// `queries()` values were arrays. A call that passes its own type argument
// still wins.
import 'hono';

declare module 'hono' {
  interface HonoRequest {
    json<T = any>(): Promise<T>;
    queries(): Record<string, string[]>;
  }
}
