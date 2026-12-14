"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import Image from "next/image";
import {
  buildScript,
  chatStates,
  rubroOf,
  type Context,
  type DoxaState,
  type Reply,
  type StepId,
} from "./doxa-chat-script";
import styles from "./doxa-chat.module.css";

type Ticks = "sent" | "read";
type Message =
  | { id: number; from: "visitor"; text: string; time: string; ticks: Ticks }
  | {
      id: number;
      from: "doxa";
      text: string;
      time: string;
      card?: { title: string; lines: string[] };
    };

const empty: Context = { business: "", service: "", day: "", slot: "" };
const reduceQuery = "(prefers-reduced-motion: reduce)";
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
const now = () =>
  new Date().toLocaleTimeString("es-AR", {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
// Typing time grows with the message length, like a person writing.
const typingTime = (text: string) => Math.min(1700, 600 + text.length * 14);
const minPose = 700;
// Clock reads live outside the component; pose() only runs from events.
const clock = () => performance.now();

// WhatsApp-style *bold*.
function rich(text: string): ReactNode[] {
  return text
    .split(/(\*[^*]+\*)/g)
    .map((part, i) =>
      part.startsWith("*") && part.endsWith("*") ? (
        <strong key={i}>{part.slice(1, -1)}</strong>
      ) : (
        part
      ),
    );
}

function TickIcon({ ticks }: { ticks: Ticks }) {
  return (
    <svg
      className={styles.ticks}
      data-read={ticks === "read"}
      viewBox="0 0 18 11"
      aria-hidden="true"
    >
      <path d="M1 5.5 4.5 9 12 1.5" />
      <path d="M6.5 9 7 9.5 14.5 2" />
    </svg>
  );
}

export function DoxaChat({
  whatsapp,
  children,
}: {
  whatsapp: string | null;
  children: ReactNode;
}) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [replies, setReplies] = useState<Reply[]>(
    () => buildScript("barber").start.replies,
  );
  const [context, setContext] = useState<Context>(empty);
  const [figure, setFigure] = useState<DoxaState>("default");
  const [typing, setTyping] = useState(false);
  const log = useRef<HTMLOListElement>(null);
  const options = useRef<HTMLDivElement>(null);
  const phone = useRef<HTMLDivElement>(null);
  const run = useRef(0);
  const nextId = useRef(0);
  // Set when a reply was chosen from the keyboard area, so the next
  // options receive focus once React has rendered them.
  const refocus = useRef(false);

  useEffect(() => {
    if (!refocus.current || replies.length === 0) return;
    refocus.current = false;
    options.current?.querySelector("button")?.focus();
  }, [replies]);

  // Doxa changes expression through a scheduler: each pose stays at least
  // `minPose` ms so quick sequences never flash, and a newer pose replaces
  // one still waiting.
  const shown = useRef(0);
  const poseTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(poseTimer.current), []);

  function pose(next: DoxaState, instant = false) {
    window.clearTimeout(poseTimer.current);
    const apply = () => {
      shown.current = clock();
      setFigure(next);
    };
    const left = minPose - (clock() - shown.current);
    if (instant || left <= 0) apply();
    else poseTimer.current = window.setTimeout(apply, left);
  }

  // Keep the newest message in view, scrolling only inside the phone.
  useEffect(() => {
    const element = log.current;
    if (!element) return;
    element.scrollTo({
      top: element.scrollHeight,
      behavior: window.matchMedia(reduceQuery).matches ? "auto" : "smooth",
    });
  }, [messages, typing, replies]);

  function restart() {
    run.current++;
    setMessages([]);
    setContext(empty);
    setTyping(false);
    pose("default", true);
    setReplies(buildScript("barber").start.replies);
  }

  async function choose(reply: Reply) {
    if (reply.next === "whatsapp") {
      if (whatsapp) window.open(whatsapp, "_blank", "noopener,noreferrer");
      return;
    }
    refocus.current = phone.current?.contains(document.activeElement) ?? false;
    if (reply.next === "restart") return restart();
    const id = ++run.current;
    const reduce = window.matchMedia(reduceQuery).matches;
    const ctx = { ...context, ...reply.set };
    const step = buildScript(rubroOf(ctx.business))[reply.next as StepId];
    const visitorId = nextId.current++;
    setContext(ctx);
    setReplies([]);
    setMessages((list) => [
      ...list,
      {
        id: visitorId,
        from: "visitor",
        text: (reply.says ?? reply.label)(ctx),
        time: now(),
        ticks: "sent",
      },
    ]);
    await wait(reduce ? 0 : 450);
    if (id !== run.current) return;
    // Read receipts turn blue as Doxa starts answering.
    setMessages((list) =>
      list.map((message) =>
        message.id === visitorId ? { ...message, ticks: "read" } : message,
      ),
    );
    for (const message of step.doxa) {
      const text = message.text(ctx);
      const duration = reduce ? 0 : typingTime(text);
      setTyping(true);
      const [first, second] = message.thinking ?? ["typing"];
      pose(first, reduce);
      if (second) {
        await wait(duration * 0.55);
        if (id !== run.current) return;
        pose(second, reduce);
        await wait(duration * 0.45 + (reduce ? 0 : 500));
      } else await wait(duration);
      if (id !== run.current) return;
      setTyping(false);
      pose(message.state, reduce);
      setMessages((list) => [
        ...list,
        {
          id: nextId.current++,
          from: "doxa",
          text,
          time: now(),
          card: message.card?.(ctx),
        },
      ]);
      await wait(reduce ? 0 : 380);
      if (id !== run.current) return;
    }
    setReplies(step.replies);
  }

  const status = typing ? "escribiendo…" : "en línea";
  const business = context.business || "Agendoxa";

  return (
    <div className={styles.layout}>
      <div className={styles.copy} data-reveal>
        {children}
      </div>
      <figure
        className={styles.figure}
        aria-hidden="true"
        data-reveal-self="slide-up"
      >
        <span className={styles.figureShadow} />
        {/* Every expression stays mounted and stacked; only the active one
            is visible, so changes crossfade without reloading an image. */}
        <div className={styles.figureFloat}>
          {chatStates.map((state) => (
            <Image
              key={state}
              className={styles.figureImage}
              data-active={state === figure || undefined}
              src={`/doxa-agent/states/doxa-${state}.webp`}
              width={640}
              height={640}
              unoptimized
              alt=""
            />
          ))}
        </div>
      </figure>
      <div
        id="como-funciona"
        className={styles.chatArea}
        data-reveal-self="scale"
      >
        <div className={styles.window} ref={phone}>
          <div className={styles.bar}>
            <Image
              className={styles.avatar}
              src="/doxa-agent/avatar/doxa-default.webp"
              width={44}
              height={44}
              unoptimized
              alt=""
            />
            <div className={styles.who}>
              <strong>Doxa · {business}</strong>
              <span aria-live="polite">{status}</span>
            </div>
          </div>
          <ol
            className={styles.log}
            ref={log}
            role="log"
            aria-label="Conversación de ejemplo con Doxa"
          >
            <li className={styles.day} aria-hidden="true">
              <span>HOY</span>
            </li>
            <li className={styles.notice}>
              <span>
                Conversación de ejemplo: elegí qué responder y mirá cómo Doxa
                agenda un turno.
              </span>
            </li>
            {messages.map((message) => (
              <li
                key={message.id}
                className={
                  message.from === "doxa" ? styles.incoming : styles.outgoing
                }
              >
                <span className={styles.sr}>
                  {message.from === "doxa" ? "Doxa: " : "Vos: "}
                </span>
                {message.from === "doxa" && message.card && (
                  <span className={styles.card}>
                    <b>{message.card.title}</b>
                    {message.card.lines.map((line) => (
                      <span key={line}>{line}</span>
                    ))}
                  </span>
                )}
                <span className={styles.text}>{rich(message.text)}</span>
                <span className={styles.meta} aria-hidden="true">
                  {message.time}
                  {message.from === "visitor" && (
                    <TickIcon ticks={message.ticks} />
                  )}
                </span>
              </li>
            ))}
            {typing && (
              <li className={styles.typingBubble} aria-hidden="true">
                <i />
                <i />
                <i />
              </li>
            )}
          </ol>
          <div
            className={styles.replies}
            ref={options}
            role="group"
            aria-label="Respuestas sugeridas"
          >
            {replies.map((reply) => {
              const text = reply.label(context);
              const toWhatsapp = reply.next === "whatsapp";
              if (toWhatsapp && !whatsapp) return null;
              return (
                <button
                  key={text}
                  type="button"
                  data-primary={toWhatsapp || undefined}
                  onClick={() => choose(reply)}
                >
                  {text}
                  {toWhatsapp && <span aria-hidden="true"> ↗</span>}
                </button>
              );
            })}
            {!replies.length && (
              <span className={styles.hint} aria-hidden="true">
                Doxa está respondiendo…
              </span>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
