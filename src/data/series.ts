// A series is one topic told over several posts.
// List every planned part here; a part becomes a link once a post with
// `series: <slug>` and `seriesPart: <n>` exists in src/content/blog.
export interface SeriesDef {
  slug: string;
  title: string;
  description: string;
  parts: { part: number; title: string; blurb?: string }[];
}

export const SERIES: SeriesDef[] = [
  {
    slug: 'aspora-observability-stack',
    title: 'The Aspora Observability Stack',
    description:
      'These posts are long and detailed, on purpose. I grew most as an engineer by looking inside tools, not just deploying them. Nine parts on how we chose, tested and run observability at a mid-sized startup, what we got wrong, and how it saves us over $250K a year. I hope it helps you make better decisions. Cheers!',
    parts: [
      { part: 1, title: 'Why we self-host observability', blurb: 'Buy vs own, our constraints, the 7 criteria and the two-front migration.' },
      { part: 2, title: 'Why we chose VictoriaMetrics', blurb: 'Thanos vs Mimir vs VictoriaMetrics, by workload.' },
      { part: 3, title: 'Why we chose Quickwit', blurb: 'Searching more than 20 TB of logs a month on S3, and why Kafka sits in front.' },
      { part: 4, title: 'Why we chose Tempo', blurb: 'Keeping traces without sampling them, or indexing every span.' },
      { part: 5, title: 'Why we chose Odigos, and how our eBPF tracing works', blurb: 'Auto-instrumenting around 70 services, with eBPF for Go.' },
      { part: 6, title: 'The visualization layer: Grafana and the tools around it', blurb: 'One Grafana over many regions, a CLI and an AI assistant.' },
      { part: 7, title: 'Alerts worth waking up for', blurb: 'Four kinds of alerts, who gets them, and keeping the noise down.' },
      { part: 8, title: 'Who watches the watchers', blurb: 'How the observability stack monitors itself.' },
      { part: 9, title: 'The scorecard', blurb: 'The whole stack against the 7 criteria: performance, cost, what’s next.' },
    ],
  },
];
