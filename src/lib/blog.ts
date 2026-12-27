import { getCollection, type CollectionEntry } from 'astro:content';
import { SERIES, type SeriesDef } from '../data/series';

export type Post = CollectionEntry<'blog'>;

export async function getPosts(): Promise<Post[]> {
  const posts = await getCollection('blog', ({ data }) => import.meta.env.DEV || !data.draft);
  // newest first; parts of a series published on the same day stay in reading order
  return posts.sort(
    (a, b) => b.data.date.valueOf() - a.data.date.valueOf() || (a.data.seriesPart ?? 0) - (b.data.seriesPart ?? 0),
  );
}

export const postUrl = (post: Post) => `/blog/${post.id}/`;
export const seriesUrl = (slug: string) => `/blog/series/${slug}/`;

export function readingMinutes(body = ''): number {
  // count prose only: code and diagram blocks would inflate the estimate
  const words = body.replace(/```[\s\S]*?```/g, '').split(/\s+/).filter(Boolean).length;
  return Math.max(1, Math.round(words / 230));
}

export const formatDate = (d: Date) =>
  d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });

export interface SeriesPart {
  part: number;
  title: string;
  blurb?: string;
  post?: Post;
}

export interface ResolvedSeries extends SeriesDef {
  url: string;
  resolvedParts: SeriesPart[];
  published: number;
}

export function resolveSeries(def: SeriesDef, posts: Post[]): ResolvedSeries {
  const inSeries = posts.filter((p) => p.data.series === def.slug);
  const resolvedParts = def.parts.map((p) => ({
    ...p,
    post: inSeries.find((post) => post.data.seriesPart === p.part),
  }));
  return { ...def, url: seriesUrl(def.slug), resolvedParts, published: resolvedParts.filter((p) => p.post).length };
}

export function getSeries(slug: string | undefined, posts: Post[]): ResolvedSeries | undefined {
  const def = SERIES.find((s) => s.slug === slug);
  return def ? resolveSeries(def, posts) : undefined;
}

export function getAllSeries(posts: Post[]): ResolvedSeries[] {
  return SERIES.map((s) => resolveSeries(s, posts));
}
