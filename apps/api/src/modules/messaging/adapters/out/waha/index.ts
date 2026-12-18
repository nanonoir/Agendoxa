// Internal WAHA/GOWS adapter barrel (MSG-03 #112).
// Deliberately does NOT define or export a NestJS module (ND-4B).

export * from './waha-pinning.js';
export * from './waha-config.js';
export * from './waha-http.client.js';
export * from './waha-messaging-transport.adapter.js';
export * from './waha-session-lifecycle.adapter.js';
export * from './waha-presence.adapter.js';
export * from './waha-contact-directory.adapter.js';
