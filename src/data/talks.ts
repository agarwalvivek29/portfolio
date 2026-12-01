import debeziumShowcase from '../assets/talks/debezium-showcase-003.jpg';
import type { ImageMetadata } from 'astro';

export interface Talk {
  title: string;
  event: string;
  format: string;
  /** ISO date-time of the session */
  date: string;
  url: string;
  thumbnail?: ImageMetadata;
  abstract: string;
}

export const TALKS: Talk[] = [
  {
    title: 'The dormant connector that took down our database — and the heartbeat that would’ve saved it',
    event: 'Debezium Community Showcase #003',
    format: 'Lightning talk',
    date: '2026-12-15T13:00:00Z',
    url: 'https://www.youtube.com/watch?v=Ze7PquO4-xA',
    thumbnail: debeziumShowcase,
    abstract:
      'A Debezium connector that captured almost nothing froze its Postgres replication slot, and WAL from every other tenant piled up behind it to 529 GB. A routine restart then pushed the database writer past 80% CPU. The talk walks through why, from WAL and LSNs up, and covers the heartbeat that prevents it, the alert that gives weeks of warning, and the guardrail that limits the damage.',
  },
];
