import { createTransport } from 'nodemailer';

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
}

/** Hands one message to a mail server. Rejects when the server does not accept it. */
export interface Mailer {
  send(message: EmailMessage): Promise<void>;
  close(): void;
}

/** Sends through the SMTP server in `smtpUrl`, e.g. `smtps://user:password@smtp.example.com`. */
export function createMailer({ smtpUrl, from }: { smtpUrl: string; from: string }): Mailer {
  const transport = createTransport({
    url: smtpUrl,
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 30_000,
    // Messages are built here from plain strings: nothing in one may make the library read a
    // file or fetch an address.
    disableFileAccess: true,
    disableUrlAccess: true,
  });
  return {
    async send({ to, subject, text, html }) {
      await transport.sendMail({
        from,
        // An object is used as it is; a string would be parsed as a list of recipients.
        to: { name: '', address: to },
        subject,
        text,
        html,
        headers: { 'Auto-Submitted': 'auto-generated' },
      });
    },
    close: () => transport.close(),
  };
}
