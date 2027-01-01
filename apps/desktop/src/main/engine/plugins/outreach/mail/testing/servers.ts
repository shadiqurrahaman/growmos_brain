/** Small IMAP and SMTP servers on 127.0.0.1, only as much as the tests need. */
import { createServer as createTcp, type AddressInfo, type Server, type Socket } from "node:net";
import { createServer as createTls, TLSSocket } from "node:tls";
import { testCertificate } from "./certificate";

export const credentials = testCertificate();
export const PASSWORD = "correct-password-123";

function listen(server: Server, sockets: Set<Socket>) {
  server.on("connection", (socket: Socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => {});
  });
  return new Promise<number>((resolve) => server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port)));
}

function shutdown(server: Server, sockets: Set<Socket>) {
  for (const socket of sockets) socket.destroy();
  return new Promise<void>((resolve) => server.close(() => resolve()));
}

// ---------- SMTP ----------

export type SmtpBehaviour = {
  security?: "ssl" | "starttls" | "none";
  /** Receive the whole email and never answer. */
  hangAfterData?: boolean;
  /** Cut the connection after receiving the whole email, without answering. */
  dropAfterData?: boolean;
  /** Cut the connection when the client asks to send the text. */
  dropBeforeData?: boolean;
  rejectRecipient?: boolean;
  rejectData?: boolean;
};

export async function smtpServer(behaviour: SmtpBehaviour = {}) {
  const security = behaviour.security ?? "ssl";
  const received: string[] = [];
  const commands: string[] = [];
  const sockets = new Set<Socket>();

  const session = (socket: Socket, secure: boolean, greet: boolean) => {
    let buffer = "";
    let data = false;
    const reply = (line: string) => socket.write(line + "\r\n");
    const onData = (chunk: Buffer) => {
      buffer += chunk.toString("latin1");
      if (data) {
        const end = buffer.indexOf("\r\n.\r\n");
        if (end < 0) return;
        received.push(Buffer.from(buffer.slice(0, end + 2).replace(/^\.\./gm, "."), "latin1").toString("utf8"));
        buffer = buffer.slice(end + 5);
        data = false;
        if (behaviour.hangAfterData) return;
        if (behaviour.dropAfterData) return void socket.destroy();
        reply(behaviour.rejectData ? "554 5.6.0 Message refused" : "250 2.0.0 OK");
      }
      let at: number;
      while (!data && (at = buffer.indexOf("\r\n")) >= 0) {
        const line = buffer.slice(0, at);
        buffer = buffer.slice(at + 2);
        commands.push(line);
        const verb = line.split(" ")[0]!.toUpperCase();
        if (verb === "EHLO") {
          reply(`250-test\r\n${security === "starttls" && !secure ? "250-STARTTLS\r\n" : ""}250 AUTH PLAIN`);
        } else if (verb === "STARTTLS" && security === "starttls") {
          reply("220 go ahead");
          socket.off("data", onData);
          const upgraded = new TLSSocket(socket, { isServer: true, ...credentials });
          upgraded.on("error", () => {});
          session(upgraded, true, false);
        } else if (verb === "AUTH") {
          const given = Buffer.from(line.split(" ")[2] ?? "", "base64").toString().split("\0")[2];
          // Echoes the password, as a careless server might: it must never reach an error text.
          reply(given === PASSWORD ? "235 2.7.0 OK" : `535 5.7.8 Bad credentials ${given}`);
        } else if (verb === "MAIL") reply("250 OK");
        else if (verb === "RCPT") reply(behaviour.rejectRecipient ? "550 5.1.1 No such user" : "250 OK");
        else if (verb === "DATA") {
          if (behaviour.dropBeforeData) return void socket.destroy();
          data = true;
          reply("354 go ahead");
        } else if (verb === "QUIT") socket.end("221 bye\r\n");
        else reply("502 not supported");
      }
    };
    socket.on("data", onData);
    if (greet) reply("220 test ESMTP");
  };

  const server =
    security === "ssl"
      ? createTls(credentials, (socket) => session(socket, true, true))
      : createTcp((socket) => session(socket, false, true));
  const port = await listen(server, sockets);
  return { port, received, commands, close: () => shutdown(server, sockets) };
}

// ---------- IMAP ----------

export type StoredMessage = { uid: number; raw: string; date: Date };
export type Folder = { name: string; flags: string; messages: StoredMessage[] };

export function imapMessage(uid: number, raw: string, date = new Date()): StoredMessage {
  return { uid, raw: raw.replace(/\r?\n/g, "\r\n"), date };
}

export async function imapServer(options: { rejectAppend?: boolean } = {}) {
  const state = {
    uidValidity: 7,
    folders: [
      { name: "INBOX", flags: "", messages: [] as StoredMessage[] },
      { name: "Sent", flags: "\\Sent", messages: [] as StoredMessage[] },
    ] as Folder[],
    commands: [] as string[],
  };
  const sockets = new Set<Socket>();
  const inbox = () => state.folders[0]!;

  const headers = (message: StoredMessage, names: string[]) => {
    const head = message.raw.split("\r\n\r\n")[0]!;
    const fields = head.split(/\r\n(?![ \t])/).filter((f) => names.includes(f.split(":")[0]!.toUpperCase()));
    return fields.map((f) => f + "\r\n").join("") + "\r\n";
  };

  const session = (socket: Socket) => {
    let buffer = Buffer.alloc(0);
    let pending = "";
    let literal: number | null = null;
    let selected = inbox();
    const send = (line: string) => socket.write(line + "\r\n");

    const handle = (command: string, appended: string | null) => {
      const [tag, ...rest] = command.split(" ");
      let verb = rest.shift()!.toUpperCase();
      if (verb === "UID") verb = `UID ${rest.shift()!.toUpperCase()}`;
      const args = rest.join(" ");
      state.commands.push(`${verb} ${verb === "LOGIN" || verb === "AUTHENTICATE" ? "" : args}`.trim());
      const ok = () => send(`${tag} OK done`);

      if (verb === "CAPABILITY") {
        send("* CAPABILITY IMAP4rev1");
        ok();
      } else if (verb === "LOGIN") {
        if (args.includes(PASSWORD)) ok();
        else send(`${tag} NO [AUTHENTICATIONFAILED] Invalid credentials ${args}`);
      } else if (verb === "LIST") {
        for (const folder of state.folders) {
          const wanted = args.split(" ").slice(1).join(" ").replace(/"/g, "");
          if (wanted === "*" || wanted === "%" || wanted === folder.name) send(`* LIST (${folder.flags}) "/" "${folder.name}"`);
        }
        ok();
      } else if (verb === "EXAMINE" || verb === "SELECT") {
        const name = args.replace(/^"|"$/g, "");
        const folder = state.folders.find((f) => f.name.toUpperCase() === name.toUpperCase());
        if (!folder) return void send(`${tag} NO no such mailbox`);
        selected = folder;
        send(`* ${folder.messages.length} EXISTS`);
        send(`* OK [UIDVALIDITY ${state.uidValidity}] ok`);
        send(`* OK [UIDNEXT ${folder.messages.length + 100}] ok`);
        send(`${tag} OK [${verb === "EXAMINE" ? "READ-ONLY" : "READ-WRITE"}] done`);
      } else if (verb === "UID SEARCH") {
        const header = /HEADER\s+"?message-id"?\s+"?([^"\r\n]+)"?/i.exec(args);
        const found = selected.messages.filter((m) => !header || headers(m, ["MESSAGE-ID"]).includes(header[1]!));
        send(`* SEARCH ${found.map((m) => m.uid).join(" ")}`.trim());
        ok();
      } else if (verb === "UID FETCH") {
        const set = args.split(" ")[0]!.split(",").flatMap((part) => {
          const [from, to = from] = part.split(":").map(Number);
          return selected.messages.filter((m) => m.uid >= from! && m.uid <= to!);
        });
        for (const message of set) {
          const number = selected.messages.indexOf(message) + 1;
          const fields = /HEADER\.FIELDS \(([^)]*)\)/i.exec(args);
          const body = Buffer.from(fields ? headers(message, fields[1]!.toUpperCase().split(" ")) : message.raw);
          const section = fields ? `BODY[HEADER.FIELDS (${fields[1]})]` : "BODY[]<0>";
          const date = message.date.toUTCString().replace(/^\w+, (\d+) (\w+) (\d+) (\S+) GMT$/, "$1-$2-$3 $4 +0000");
          socket.write(`* ${number} FETCH (UID ${message.uid} INTERNALDATE "${date}" ${section} {${body.length}}\r\n`);
          socket.write(body);
          send(")");
        }
        ok();
      } else if (verb === "APPEND") {
        if (options.rejectAppend) return void send(`${tag} NO over quota`);
        const name = args.split(" ")[0]!.replace(/"/g, "");
        const folder = state.folders.find((f) => f.name === name)!;
        folder.messages.push({ uid: folder.messages.length + 1, raw: appended!, date: new Date() });
        ok();
      } else if (verb === "LOGOUT") {
        send("* BYE");
        ok();
        socket.end();
      } else ok();
    };

    let appended: string | null = null;
    socket.on("data", (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      for (;;) {
        if (literal !== null) {
          if (buffer.length < literal) return;
          const value = buffer.subarray(0, literal).toString("utf8");
          buffer = buffer.subarray(literal);
          literal = null;
          if (/ APPEND /i.test(pending)) appended = value;
          else pending += `"${value}"`;
          continue;
        }
        const at = buffer.indexOf("\r\n");
        if (at < 0) return;
        const line = buffer.subarray(0, at).toString("utf8");
        buffer = buffer.subarray(at + 2);
        const size = /\{(\d+)(\+?)\}$/.exec(line);
        if (size) {
          pending += line.slice(0, size.index);
          literal = Number(size[1]);
          if (!size[2]) send("+ go ahead");
          continue;
        }
        const command = pending + line;
        pending = "";
        if (command) handle(command, appended);
        appended = null;
      }
    });
    send("* OK [CAPABILITY IMAP4rev1] ready");
  };

  const server = createTls(credentials, session);
  const port = await listen(server, sockets);
  return { port, state, inbox, sent: () => state.folders[1]!, close: () => shutdown(server, sockets) };
}
