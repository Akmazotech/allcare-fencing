import 'dotenv/config';
import express, {type Request, type Response} from 'express';
import fs from 'fs';
import nodemailer from 'nodemailer';
import path from 'path';
import {fileURLToPath} from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const RECIPIENT_EMAIL = process.env.QUOTE_RECIPIENT_EMAIL || 'jmbarnett@hotmail.com.au';
const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;
const ALLOWED_IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

interface QuoteAttachmentInput {
  name: string;
  type: string;
  dataUrl: string;
}

interface ValidatedQuote {
  fullName: string;
  phone: string;
  email: string;
  suburb: string;
  serviceType: string;
  description: string;
  attachment?: {
    filename: string;
    contentType: string;
    buffer: Buffer;
  };
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeFilename(rawName: string): string {
  const base = path.basename(rawName || 'site-photo.jpg');
  const cleaned = base.replace(/[^a-zA-Z0-9._-]/g, '_');
  return cleaned.slice(0, 80) || 'site-photo.jpg';
}

function isSmtpConfigured(): boolean {
  return Boolean(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS);
}

function isResendConfigured(): boolean {
  return Boolean(process.env.RESEND_API_KEY);
}

function validateQuotePayload(body: unknown): {data?: ValidatedQuote; error?: string} {
  if (!body || typeof body !== 'object') {
    return {error: 'Invalid request payload.'};
  }

  const record = body as Record<string, unknown>;
  const fullName = typeof record.fullName === 'string' ? record.fullName.trim() : '';
  const phone = typeof record.phone === 'string' ? record.phone.trim() : '';
  const email = typeof record.email === 'string' ? record.email.trim() : '';
  const suburb = typeof record.suburb === 'string' ? record.suburb.trim() : '';
  const serviceType = typeof record.serviceType === 'string' ? record.serviceType.trim() : '';
  const description = typeof record.description === 'string' ? record.description.trim() : '';

  if (fullName.length < 2 || fullName.length > 120) {
    return {error: 'Please enter your full name (2 to 120 characters).'};
  }
  if (phone.length < 6 || phone.length > 40 || !/^[0-9+\s()-]+$/.test(phone)) {
    return {error: 'Please enter a valid Australian phone or mobile number.'};
  }
  if (email.length < 5 || email.length > 160 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return {error: 'Please enter a valid email address.'};
  }
  if (suburb.length < 2 || suburb.length > 100) {
    return {error: 'Please enter your property suburb.'};
  }
  if (serviceType.length < 2 || serviceType.length > 100) {
    return {error: 'Please select the type of fencing service required.'};
  }
  if (description.length < 5 || description.length > 3000) {
    return {error: 'Please provide a brief project description (5 to 3000 characters).'};
  }

  let validatedAttachment: ValidatedQuote['attachment'];
  if (record.attachment !== undefined && record.attachment !== null) {
    if (typeof record.attachment !== 'object') {
      return {error: 'Invalid photo attachment format.'};
    }
    const att = record.attachment as Partial<QuoteAttachmentInput>;
    if (typeof att.type !== 'string' || !ALLOWED_IMAGE_TYPES.has(att.type)) {
      return {error: 'Photo attachment must be a JPG, PNG, or WebP image.'};
    }
    if (typeof att.dataUrl !== 'string') {
      return {error: 'Invalid image payload.'};
    }
    const match = att.dataUrl.match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/);
    if (!match || match[1] !== att.type) {
      return {error: 'Invalid image encoding.'};
    }
    const buffer = Buffer.from(match[2], 'base64');
    if (buffer.byteLength === 0 || buffer.byteLength > MAX_ATTACHMENT_BYTES) {
      return {error: 'Photo attachment must be 5 MB or smaller.'};
    }
    validatedAttachment = {
      filename: sanitizeFilename(typeof att.name === 'string' ? att.name : 'site-photo.jpg'),
      contentType: att.type,
      buffer,
    };
  }

  return {
    data: {
      fullName,
      phone,
      email,
      suburb,
      serviceType,
      description,
      attachment: validatedAttachment,
    },
  };
}

function buildEmailContent(quote: ValidatedQuote): {subject: string; text: string; html: string} {
  const subject = `Free Quote Enquiry: ${quote.serviceType} – ${quote.suburb} (${quote.fullName})`;

  const text = [
    'New Free Quote Enquiry via All Care Fencing Website',
    '====================================================',
    `Full Name: ${quote.fullName}`,
    `Phone: ${quote.phone}`,
    `Email: ${quote.email}`,
    `Property Suburb: ${quote.suburb}`,
    `Service Required: ${quote.serviceType}`,
    quote.attachment ? `Photo Attached: ${quote.attachment.filename}` : 'Photo Attached: None',
    '',
    'Project Description:',
    quote.description,
  ].join('\n');

  const html = `
    <div style="font-family: Arial, sans-serif; color: #1a201c; max-width: 600px; line-height: 1.5;">
      <h2 style="color: #1f4d36; margin-bottom: 16px;">New Free Quote Enquiry – All Care Fencing</h2>
      <table style="width: 100%; border-collapse: collapse; margin-bottom: 20px;">
        <tr><td style="padding: 8px 0; border-bottom: 1px solid #e5e7eb; font-weight: bold; width: 160px;">Full Name</td><td style="padding: 8px 0; border-bottom: 1px solid #e5e7eb;">${escapeHtml(quote.fullName)}</td></tr>
        <tr><td style="padding: 8px 0; border-bottom: 1px solid #e5e7eb; font-weight: bold;">Phone</td><td style="padding: 8px 0; border-bottom: 1px solid #e5e7eb;">${escapeHtml(quote.phone)}</td></tr>
        <tr><td style="padding: 8px 0; border-bottom: 1px solid #e5e7eb; font-weight: bold;">Email</td><td style="padding: 8px 0; border-bottom: 1px solid #e5e7eb;">${escapeHtml(quote.email)}</td></tr>
        <tr><td style="padding: 8px 0; border-bottom: 1px solid #e5e7eb; font-weight: bold;">Property Suburb</td><td style="padding: 8px 0; border-bottom: 1px solid #e5e7eb;">${escapeHtml(quote.suburb)}</td></tr>
        <tr><td style="padding: 8px 0; border-bottom: 1px solid #e5e7eb; font-weight: bold;">Service Required</td><td style="padding: 8px 0; border-bottom: 1px solid #e5e7eb;">${escapeHtml(quote.serviceType)}</td></tr>
      </table>
      <h3 style="color: #16231d; margin-bottom: 8px;">Project Description</h3>
      <p style="background: #f7f6f2; padding: 14px; border-radius: 6px; white-space: pre-wrap;">${escapeHtml(quote.description)}</p>
    </div>
  `;

  return {subject, text, html};
}

async function sendViaSmtp(quote: ValidatedQuote): Promise<void> {
  const port = Number(process.env.SMTP_PORT || '587');
  const secure = process.env.SMTP_SECURE === 'true' || port === 465;

  const transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port,
    secure,
    auth: {
      user: process.env.SMTP_USER,
      pass: process.env.SMTP_PASS,
    },
  });

  const {subject, text, html} = buildEmailContent(quote);
  const fromAddress = process.env.SMTP_FROM || process.env.SMTP_USER;

  await transporter.sendMail({
    from: `"All Care Fencing Website" <${fromAddress}>`,
    to: RECIPIENT_EMAIL,
    replyTo: quote.email,
    subject,
    text,
    html,
    attachments: quote.attachment
      ? [
          {
            filename: quote.attachment.filename,
            content: quote.attachment.buffer,
            contentType: quote.attachment.contentType,
          },
        ]
      : undefined,
  });
}

async function sendViaResend(quote: ValidatedQuote): Promise<void> {
  const {subject, text, html} = buildEmailContent(quote);
  const fromAddress = process.env.SMTP_FROM || 'All Care Fencing <onboarding@resend.dev>';

  const payload: Record<string, unknown> = {
    from: fromAddress,
    to: [RECIPIENT_EMAIL],
    reply_to: quote.email,
    subject,
    text,
    html,
  };

  if (quote.attachment) {
    payload.attachments = [
      {
        filename: quote.attachment.filename,
        content: quote.attachment.buffer.toString('base64'),
      },
    ];
  }

  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });

  if (!response.ok) {
    const errText = await response.text();
    throw new Error(`Resend API error (${response.status}): ${errText}`);
  }
}

async function startServer() {
  const app = express();
  app.use(express.json({limit: '8mb'}));

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({status: 'ok'});
  });

  app.get('/api/quote/config', (_req: Request, res: Response) => {
    res.json({
      emailConfigured: isSmtpConfigured() || isResendConfigured(),
      recipientEmail: RECIPIENT_EMAIL,
    });
  });

  app.post('/api/quote', async (req: Request, res: Response) => {
    const validation = validateQuotePayload(req.body);
    if (!validation.data) {
      res.status(400).json({
        ok: false,
        sent: false,
        error: validation.error || 'Please check the form fields and try again.',
      });
      return;
    }

    const quote = validation.data;

    if (!isSmtpConfigured() && !isResendConfigured()) {
      res.status(200).json({
        ok: false,
        sent: false,
        configured: false,
        reason: 'EMAIL_NOT_CONFIGURED',
        recipientEmail: RECIPIENT_EMAIL,
        message:
          'Direct server email delivery is not configured yet. Please use the email app button below to send your enquiry to jmbarnett@hotmail.com.au, or call John on 0418 350 243.',
      });
      return;
    }

    try {
      if (isSmtpConfigured()) {
        await sendViaSmtp(quote);
      } else {
        await sendViaResend(quote);
      }

      res.status(200).json({
        ok: true,
        sent: true,
        configured: true,
        recipientEmail: RECIPIENT_EMAIL,
        message: `Thank you, ${quote.fullName}. Your quote enquiry has been sent to All Care Fencing (${RECIPIENT_EMAIL}).`,
      });
    } catch (error) {
      console.error('Quote email delivery failed:', error);
      res.status(502).json({
        ok: false,
        sent: false,
        configured: true,
        error:
          'We could not deliver your email automatically right now. Please use your email app to send to jmbarnett@hotmail.com.au or call John directly on 0418 350 243.',
      });
    }
  });

  const isProd = process.env.NODE_ENV === 'production';

  if (!isProd) {
    const {createServer: createViteServer} = await import('vite');
    const vite = await createViteServer({
      server: {middlewareMode: true},
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      const indexPath = path.join(distDir, 'index.html');
      if (fs.existsSync(indexPath)) {
        res.sendFile(indexPath);
      } else {
        res.status(404).send('Build output not found.');
      }
    });
  }

  const port = Number(process.env.PORT) || 3000;
  app.listen(port, '0.0.0.0', () => {
    console.log(`All Care Fencing server running on http://0.0.0.0:${port}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
