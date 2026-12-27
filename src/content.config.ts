import { defineCollection, z } from 'astro:content';
import { glob } from 'astro/loaders';

const blog = defineCollection({
  loader: glob({ pattern: '**/*.md', base: './src/content/blog' }),
  schema: ({ image }) => z.object({
    title: z.string(),
    subtitle: z.string().optional(),
    description: z.string(),
    author: z.string().default('Vivek Agarwal'),
    date: z.coerce.date(),
    updated: z.coerce.date().optional(),
    tags: z.array(z.string()).default([]),
    // slug of an entry in src/data/series.ts
    series: z.string().optional(),
    seriesPart: z.number().int().positive().optional(),
    // social preview image
    cover: image().optional(),
    // the same post on Medium
    medium: z.string().url().optional(),
    // when it goes live there; the link stays hidden until then
    mediumDate: z.coerce.date().optional(),
    draft: z.boolean().default(false),
  }),
});

export const collections = { blog };
