declare module 'morgan' {
  import type { RequestHandler } from 'express';
  function morgan(format: string): RequestHandler;
  export default morgan;
}
