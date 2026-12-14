import type { Metadata } from "next";
import localFont from "next/font/local";
import Image from "next/image";
import Link from "next/link";
import { cookies } from "next/headers";
import { connection } from "next/server";
import { DoxaChat } from "./landing/doxa-chat";
import { LandingMotion } from "./landing/landing-motion";
import styles from "./landing/landing.module.css";
import { ThemeToggle } from "./landing/theme-toggle";
import { Words } from "./landing/words";

const space = localFont({
  src: "../../node_modules/@fontsource/space-grotesk/files/space-grotesk-latin-700-normal.woff2",
  variable: "--landing-display",
  display: "swap",
});
// Real body weights: secondary text below 15px uses 500, buttons 600.
const geist = localFont({
  src: [
    {
      path: "../../node_modules/@fontsource/geist/files/geist-latin-400-normal.woff2",
      weight: "400",
    },
    {
      path: "../../node_modules/@fontsource/geist/files/geist-latin-500-normal.woff2",
      weight: "500",
    },
    {
      path: "../../node_modules/@fontsource/geist/files/geist-latin-600-normal.woff2",
      weight: "600",
    },
    {
      path: "../../node_modules/@fontsource/geist/files/geist-latin-700-normal.woff2",
      weight: "700",
    },
  ],
  variable: "--landing-body",
  display: "swap",
});
const site = "https://agendoxa.onflowlabs.com";
const defaultWhatsappNumber = "5493795053602";
const whatsappGreeting = "Hola, quiero reservar un turno!";
const title = "Agendoxa — Tus turnos, en piloto automático";
const description =
  "Conocé Doxa, el agente de IA de Agendoxa para gestionar turnos por WhatsApp, y descubrí el CRM para organizar tu negocio.";
const social = `${site}/brand/og-image.png`;
export const metadata: Metadata = {
  title,
  description,
  alternates: { canonical: site },
  openGraph: {
    title,
    description,
    url: site,
    type: "website",
    locale: "es_AR",
    images: [
      {
        url: social,
        width: 1200,
        height: 630,
        alt: "Agendoxa y Doxa",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title,
    description,
    images: [social],
  },
};

const links = [
  ["Doxa", "#doxa"],
  ["Producto", "#producto"],
  ["Cómo funciona", "#como-funciona"],
];
const features = [
  [
    "01",
    "Agenda",
    "agenda",
    "Ubicá los turnos de tu equipo y consultá la disponibilidad desde un solo lugar.",
  ],
  [
    "02",
    "Clientes",
    "clientes",
    "Encontrá las fichas de tus clientes y la información que necesitás para atenderlos.",
  ],
  [
    "03",
    "Servicios y recursos",
    "servicios-y-recursos",
    "Organizá qué ofrecés y con qué profesionales o espacios contás.",
  ],
];
// Brand-kit horizontal logo (viewBox 1734 × 408). The light variant has
// Midnight text for light surfaces; CSS swaps it with the effective theme.
function BrandLogo({ height }: { height: number }) {
  const width = Math.round((height * 1734) / 408);
  return (
    <>
      <Image
        className={styles.logoLight}
        src="/brand/agendoxa-logo-light.svg"
        width={width}
        height={height}
        alt=""
      />
      <Image
        className={styles.logoDark}
        src="/brand/agendoxa-logo-dark.svg"
        width={width}
        height={height}
        alt=""
      />
    </>
  );
}

const structuredData = {
  "@context": "https://schema.org",
  "@type": "WebSite",
  name: "Agendoxa",
  url: site,
  inLanguage: "es-AR",
};

export default async function Home() {
  await connection();
  // Stored choice from ThemeToggle; "system" follows prefers-color-scheme.
  const storedTheme = (await cookies()).get("landing-theme")?.value;
  const theme =
    storedTheme === "light" || storedTheme === "dark" ? storedTheme : "system";
  const crmEnabled = process.env.LANDING_CRM_ENABLED === "true";
  const email = process.env.LANDING_DEVLIGHTS_EMAIL?.trim();
  const password = process.env.LANDING_DEVLIGHTS_PASSWORD;
  const crm =
    crmEnabled && email && password?.trim() ? { email, password } : null;
  // Doxa's WhatsApp demo: still gated by LANDING_WHATSAPP_ENABLED; the
  // The number has a default when the variable is unset.
  const phone =
    process.env.LANDING_WHATSAPP_NUMBER?.trim() || defaultWhatsappNumber;
  const whatsapp =
    process.env.LANDING_WHATSAPP_ENABLED === "true" &&
    /^[1-9]\d{6,14}$/.test(phone)
      ? `https://api.whatsapp.com/send?phone=${phone}&text=${encodeURIComponent(whatsappGreeting)}`
      : null;

  const contactHref = whatsapp ?? "#acceso-doxa";
  const contactPhone =
    phone === defaultWhatsappNumber
      ? "+54 9 3795 05-3602"
      : whatsapp
        ? `+${phone}`
        : null;

  return (
    <div
      className={`${styles.landing} ${space.variable} ${geist.variable}`}
      lang="es-AR"
      data-landing
      data-landing-theme={theme}
    >
      <script type="application/ld+json">
        {JSON.stringify(structuredData)}
      </script>
      <a className={styles.skip} href="#contenido" data-native-anchor>
        Saltar al contenido
      </a>
      <header className={styles.header} data-header>
        <div className={styles.shell}>
          <Link
            className={styles.brand}
            href="/"
            aria-label="Agendoxa, inicio"
            data-enter="slide-down"
          >
            <BrandLogo height={30} />
          </Link>
          <nav
            className={styles.nav}
            aria-label="Principal"
            data-enter="slide-down"
          >
            {links.map(([label, href]) => (
              <a href={href} key={href}>
                {label}
              </a>
            ))}
          </nav>
          <div className={styles.headerEnd}>
            <ThemeToggle />
            <a
              className={styles.smallAction}
              href={contactHref}
              rel={whatsapp ? "noreferrer" : undefined}
              data-enter="slide-down"
              data-magnet
            >
              Hablar con Doxa <span aria-hidden="true">→</span>
            </a>
          </div>
          <button
            className={styles.menuButton}
            type="button"
            aria-label="Abrir menú"
            aria-haspopup="dialog"
            aria-controls="landing-menu"
            data-menu-open
          >
            <svg width="22" height="22" viewBox="0 0 22 22" aria-hidden="true">
              <path d="M2 8h18M2 14h18" stroke="currentColor" strokeWidth="2" />
            </svg>
          </button>
        </div>
      </header>
      <dialog id="landing-menu" className={styles.menu} aria-label="Menú">
        <div className={styles.menuTop}>
          <BrandLogo height={30} />
          <div className={styles.menuActions}>
            <ThemeToggle />
            <button type="button" aria-label="Cerrar menú">
              <span aria-hidden="true">×</span>
            </button>
          </div>
        </div>
        <nav aria-label="Principal">
          {links.map(([label, href]) => (
            <a href={href} key={href}>
              {label}
            </a>
          ))}
        </nav>
      </dialog>
      <main id="contenido">
        <section className={styles.hero} aria-labelledby="titulo">
          <div className={`${styles.shell} ${styles.heroGrid}`}>
            <div className={styles.heroCopy}>
              <p className={styles.eyebrow} data-enter="slide-up">
                AGENTE DE IA <span /> CRM DE TURNOS
              </p>
              <h1 id="titulo" data-enter="mask">
                <Words text="Tus turnos, en" />{" "}
                <em>
                  <Words text="piloto automático." />
                </em>
              </h1>
              <p className={styles.lead} data-enter="slide-up">
                Reservas por WhatsApp y una agenda para tu equipo, en un solo
                lugar.
              </p>
              <div className={styles.actions}>
                <a
                  className={styles.primary}
                  href="#acceso-doxa"
                  data-enter="slide-up"
                  data-magnet
                >
                  Hablar con Doxa <span aria-hidden="true">↗</span>
                </a>
                <a
                  className={styles.secondary}
                  href="#acceso-crm"
                  data-enter="slide-up"
                  data-magnet
                >
                  Probar CRM <span aria-hidden="true">→</span>
                </a>
              </div>
            </div>
            <div
              className={styles.stage}
              data-doxa-stage
              data-enter="scale"
              aria-hidden="true"
            >
              <div className={styles.halo} data-doxa-halo />
              <div className={styles.shadow} data-doxa-shadow />
              <div className={styles.float} data-doxa-float>
                <div className={styles.tilt} data-doxa-tilt>
                  <Image
                    className={styles.mascot}
                    src="/doxa-agent/doxa-hero.webp"
                    preload
                    sizes="(max-width: 700px) 80vw, (max-width: 1200px) 42vw, 520px"
                    width={829}
                    height={805}
                    alt=""
                  />
                </div>
              </div>
              <div className={styles.hit} data-doxa-hit />
            </div>
          </div>
          <div
            className={`${styles.shell} ${styles.heroFoot}`}
            data-enter="slide-up"
          >
            <a href="#doxa">
              <span aria-hidden="true">↓</span> Conocé cómo funciona
            </a>
            <span className={styles.heroId}>
              01 / DOXA <i aria-hidden="true">·</i> AGENTE DE IA
            </span>
            <span>WHATSAPP → AGENDA</span>
          </div>
        </section>
        <section className={`${styles.shell} ${styles.section}`} id="doxa">
          <DoxaChat whatsapp={whatsapp}>
            <p className={styles.eyebrow}>01 / CONOCÉ A DOXA</p>
            <h2>
              <Words text="De un mensaje" />{" "}
              <em>
                <Words text="a un turno." />
              </em>
            </h2>
            <p>
              Probá una conversación de ejemplo: elegí qué responder y mirá cómo
              Doxa ofrece horarios, confirma y agenda tu turno.
            </p>
          </DoxaChat>
        </section>
        <section className={styles.product} id="producto">
          <div className={`${styles.shell} ${styles.section}`}>
            <div className={styles.split} data-reveal>
              <div>
                <p className={styles.eyebrow}>02 / EL CRM</p>
                <h2>
                  <Words text="Tu negocio," />{" "}
                  <em>
                    <Words text="en un solo lugar." />
                  </em>
                </h2>
              </div>
              <p className={styles.productIntro}>
                WhatsApp es el canal de conversación. El CRM es donde tu equipo
                consulta la agenda y organiza los turnos, los clientes y los
                servicios.
              </p>
            </div>
            <div className={styles.bento} data-stagger>
              {features.map(([number, label, id, copy]) => (
                <article key={number} id={id}>
                  <span className={styles.eyebrow}>
                    {number} / {label}
                  </span>
                  <h3>{label}</h3>
                  <p>{copy}</p>
                  {number === "01" && (
                    <figure className={styles.preview}>
                      {/* One capture per theme; CSS shows the one matching
                          the landing theme. */}
                      <Image
                        className={styles.shotLight}
                        src="/landing/crm-agenda-light.webp"
                        alt="Agenda del CRM con turnos de ejemplo distribuidos por profesional"
                        width={1600}
                        height={1375}
                        sizes="(max-width: 700px) 90vw, 45vw"
                      />
                      <Image
                        className={styles.shotDark}
                        src="/landing/crm-agenda-dark.webp"
                        alt="Agenda del CRM con turnos de ejemplo distribuidos por profesional"
                        width={1600}
                        height={1375}
                        sizes="(max-width: 700px) 90vw, 45vw"
                      />
                      <figcaption>Captura del CRM · Datos ficticios</figcaption>
                    </figure>
                  )}
                </article>
              ))}
            </div>
          </div>
        </section>
        <section
          className={`${styles.shell} ${styles.section} ${styles.split}`}
          id="equipo"
        >
          <div data-reveal>
            <p className={styles.eyebrow}>03 / EL EQUIPO</p>
            <h2>
              <Words text="Hecho en equipo." />
            </h2>
          </div>
          <p data-reveal-self="slide-up">
            Agendoxa nació como un proyecto colaborativo en el bootcamp de
            Devlights, para acercar una gestión de turnos más simple a los
            negocios que trabajan con reservas.
          </p>
        </section>
        <section className={styles.closing} aria-labelledby="accesos">
          <div className={`${styles.shell} ${styles.section}`}>
            <div className={styles.closingHeading} data-reveal>
              <div>
                <p className={styles.eyebrow}>04 / ACCESOS DE EVALUACIÓN</p>
                <h2 id="accesos">
                  <Words text="Probalo en acción." />
                </h2>
              </div>
            </div>
            <div className={styles.split} data-stagger>
              <article className={styles.access} id="acceso-doxa">
                <h3>Hablar con Doxa</h3>
                <p>
                  Al continuar salís a WhatsApp de Onflowlabs. La conversación y
                  los datos se conservan hasta el fin de la evaluación; si
                  confirmás, se registra una reserva real que ocupa
                  disponibilidad.
                </p>
                {whatsapp ? (
                  <a
                    className={styles.primary}
                    href={whatsapp}
                    rel="noreferrer"
                  >
                    Probar en WhatsApp{" "}
                    <svg
                      width="20"
                      height="20"
                      viewBox="0 0 24 24"
                      fill="currentColor"
                      aria-hidden="true"
                    >
                      <path
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.7"
                        d="M3.7 17a10 10 0 1 1 3.6 3.5L2 22z"
                      />
                      <path d="M8 6.7c-.6 0-1.7 1.3-1.7 2.6 0 2.9 4.4 8 8.6 8 1.5 0 2.8-1 2.8-2.5 0-.4-2.7-1.7-3-1.6-.4.1-1 1.4-1.5 1.4-1.2-.4-3.2-2-3.8-3.4 0-.4 1.1-1.2 1-1.7l-1-2.5c-.2-.4-.8-.3-1.4-.3Z" />
                    </svg>
                  </a>
                ) : (
                  <span className={styles.status}>
                    Demo no disponible por ahora
                  </span>
                )}
              </article>
              <article className={styles.access} id="acceso-crm">
                <h3>Probar CRM</h3>
                <p>
                  El acceso de evaluación es compartido y opera sobre el negocio
                  real. No ingreses datos personales de terceros. Los registros
                  de prueba se revisan y limpian manualmente al finalizar la
                  evaluación.
                </p>
                {crmEnabled ? (
                  <>
                    {crm && (
                      <dl>
                        <dt>Correo de evaluación</dt>
                        <dd>{crm.email}</dd>
                        <dt>Contraseña de evaluación</dt>
                        <dd>{crm.password}</dd>
                      </dl>
                    )}
                    <Link
                      className={styles.primary}
                      href="/login"
                      prefetch={false}
                    >
                      Probar CRM <span aria-hidden="true">↗</span>
                    </Link>
                  </>
                ) : (
                  <span className={styles.status}>
                    Demo no disponible por ahora
                  </span>
                )}
              </article>
            </div>
          </div>
        </section>
      </main>
      <footer className={styles.footer}>
        <div className={styles.shell}>
          <div className={styles.footerColumns}>
            <div>
              <a href="#contenido" aria-label="Agendoxa, inicio">
                <Image
                  src="/brand/agendoxa-logo-dark.svg"
                  width={153}
                  height={36}
                  alt=""
                />
              </a>
              <p>
                El agente de IA que agenda tus turnos por WhatsApp, y el CRM
                donde tu equipo los organiza.
              </p>
              <a
                className={styles.whatsappIcon}
                href={contactHref}
                rel="noreferrer"
                aria-label={
                  whatsapp
                    ? "Hablar con Doxa por WhatsApp"
                    : "Ver acceso a WhatsApp"
                }
              >
                <svg
                  width="24"
                  height="24"
                  viewBox="0 0 24 24"
                  fill="currentColor"
                  aria-hidden="true"
                >
                  <path
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.7"
                    d="M3.7 17a10 10 0 1 1 3.6 3.5L2 22z"
                  />
                  <path d="M8 6.7c-.6 0-1.7 1.3-1.7 2.6 0 2.9 4.4 8 8.6 8 1.5 0 2.8-1 2.8-2.5 0-.4-2.7-1.7-3-1.6-.4.1-1 1.4-1.5 1.4-1.2-.4-3.2-2-3.8-3.4 0-.4 1.1-1.2 1-1.7l-1-2.5c-.2-.4-.8-.3-1.4-.3Z" />
                </svg>
              </a>
            </div>
            <nav aria-label="Navegación del pie">
              <h2>Navegación</h2>
              <a href="#doxa">Conocé a Doxa</a>
              <a href="#producto">El CRM</a>
              <a href="#como-funciona">Cómo funciona</a>
              <a href="#accesos">Probalo</a>
            </nav>
            <nav aria-label="Producto">
              <h2>Producto</h2>
              <a href="#doxa">Agente de IA por WhatsApp</a>
              {features.map(([, label, id]) => (
                <a key={id} href={`#${id}`}>
                  {label}
                </a>
              ))}
            </nav>
            <div>
              <h2>Contacto</h2>
              <p>WhatsApp {contactPhone}</p>
              <a
                className={styles.footerAction}
                href={contactHref}
                rel="noreferrer"
              >
                Hablar con Doxa →
              </a>
            </div>
          </div>
          <div className={styles.wordmark} aria-hidden="true">
            <Image
              src="/doxa-agent/states/doxa-waving.webp"
              width={640}
              height={640}
              alt=""
              data-reveal-self="slide-up"
            />
            <div>
              <span data-reveal-self="mask">
                agendoxa<span>.</span>
              </span>
            </div>
          </div>
          <div className={styles.footerBar}>
            <p>© 2026 Agendoxa · Nacido en el bootcamp de Devlights</p>
            <a href="#contenido">Volver arriba ↑</a>
          </div>
        </div>
      </footer>
      <LandingMotion />
    </div>
  );
}
