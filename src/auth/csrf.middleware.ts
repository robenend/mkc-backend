import { NextFunction, Request, Response } from 'express';

/**
 * Cookie-authenticated, state-changing requests must carry a custom header. Browsers cannot
 * attach custom headers to cross-site form posts, and CORS preflight blocks other origins,
 * so this (together with SameSite cookies) prevents cross-site request forgery.
 * Payment and Telegram webhooks are exempt: they authenticate with a signature or secret instead of a cookie.
 */
export function csrfMiddleware(req: Request, res: Response, next: NextFunction) {
  const safe = ['GET', 'HEAD', 'OPTIONS'].includes(req.method);
  const webhook = req.path.includes('/giving/webhook/') || req.path.includes('/telegram/webhook/');
  if (!safe && !webhook && req.header('x-requested-with') !== 'church-web') {
    res.status(403).json({ statusCode: 403, message: 'Missing request header' });
    return;
  }
  next();
}
