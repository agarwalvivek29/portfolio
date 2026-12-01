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
      'How a regulated, multi-country fintech chose, built and runs its own metrics, logs and traces — for ~$9k a month, keeping every trace, run by one engineer.',
    parts: [
      { part: 1, title: 'Why we self-host observability', blurb: 'Buy vs own, our constraints, the 7 criteria and the two-front migration.' },
      { part: 2, title: 'Why we chose VictoriaMetrics', blurb: 'Thanos vs Mimir vs VictoriaMetrics, by workload.' },
      { part: 3, title: 'Why we chose Quickwit', blurb: 'Searching ~15 TB of logs a month on S3, and why Kafka sits in front.' },
      { part: 4, title: 'Why we chose Tempo', blurb: 'Keeping 100% of traces without indexing them.' },
      { part: 5, title: 'Why Odigos, and how our eBPF tracing works', blurb: 'Auto-instrumenting 65 services, eBPF for Go on EKS Auto Mode.' },
      { part: 6, title: 'One pane, many regions', blurb: 'Grafana, cross-signal correlation and data residency.' },
      { part: 7, title: 'Who watches the watchers', blurb: 'Alerting as code, and how the stack monitors itself.' },
      { part: 8, title: 'The scorecard', blurb: 'The whole stack against the 7 criteria: performance, cost, what’s next.' },
    ],
  },
];
