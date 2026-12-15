declare module 'morgan' {
  import type { RequestHandler } from 'express';
  export default function morgan(format: string): RequestHandler;
}
