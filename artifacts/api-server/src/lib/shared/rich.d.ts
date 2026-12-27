// Types of rich.js, which is the same file in every project that posts payment cards.
export type Emoji = [id: string, glyph: string];
export type Row = [icon: Emoji, label: string, value: string, copy?: boolean] | false | null | undefined | "";
export type CardMessage = { icon: Emoji; title: string; lead?: [Emoji, string]; rows: Row[]; text?: string; foot?: [Emoji, string] | null; lost?: string };
export type Photo = { image: Uint8Array; mime: string } | { file: string } | null;
export type Card = {
  chat: string | number;
  id: number;
  msg: CardMessage;
  buttons?: ((plain?: boolean) => { inline_keyboard: unknown[][] }) | null;
  photo?: Photo;
  silent?: boolean;
  save?: (id: number) => unknown;
};
export type Call = (method: string, body: any) => Promise<any>;
export function smallCaps(v: unknown): string;
export function post(call: Call, card: Omit<Card, "id" | "save">): Promise<{ message_id: number; photoShown: boolean }>;
export function repaint(call: Call, card: Card): Promise<void>;
export function inTurn<T>(key: unknown, work: () => Promise<T>): Promise<T>;
