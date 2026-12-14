// bcrypt ships no types; only what the demo accounts use (same shape as the
// API's identity module declaration).
declare module 'bcrypt' {
  export function hash(data: string, saltOrRounds: number): Promise<string>;
  export function compare(data: string, encrypted: string): Promise<boolean>;
}
