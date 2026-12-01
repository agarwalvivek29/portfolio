import cka from '../assets/certs/cka.png';
import ckad from '../assets/certs/ckad.png';
import kcna from '../assets/certs/kcna.png';
import kcsa from '../assets/certs/kcsa.png';
import deeplearningAi from '../assets/certs/deeplearning-ai.png';
import type { ImageMetadata } from 'astro';

export const CREDLY_PROFILE = 'https://www.credly.com/users/agarwalvivek29';

export interface Cert {
  code: string;
  name: string;
  issuer: string;
  /** ISO date; omit while still in progress */
  issued?: string;
  /** public verification link */
  url?: string;
  badge?: ImageMetadata;
  /** small square issuer logo, used for non-Kubernetes certs */
  logo?: ImageMetadata;
}

// The five certifications that make up CNCF Kubestronaut.
export const KUBESTRONAUT: Cert[] = [
  { code: 'CKA', name: 'Certified Kubernetes Administrator', issuer: 'The Linux Foundation', issued: '2026-09-01', badge: cka, url: 'https://www.credly.com/badges/bd415776-41bc-4bc1-85a3-82b09fa59098/public_url' },
  { code: 'CKAD', name: 'Certified Kubernetes Application Developer', issuer: 'The Linux Foundation', issued: '2026-07-19', badge: ckad, url: 'https://www.credly.com/badges/84675131-4c22-43bd-98e7-92ac557cf14d/public_url' },
  { code: 'KCSA', name: 'Kubernetes and Cloud Native Security Associate', issuer: 'The Linux Foundation', issued: '2026-08-29', badge: kcsa, url: 'https://www.credly.com/badges/16da1ea7-2cac-42f8-8821-d828985ee992/public_url' },
  { code: 'KCNA', name: 'Kubernetes and Cloud Native Associate', issuer: 'The Linux Foundation', issued: '2026-07-13', badge: kcna, url: 'https://www.credly.com/badges/5950052c-70bd-4375-9bdb-7cc84181de5c/public_url' },
  // In progress: add issued, url and badge once passed (download the badge from Credly into src/assets/certs/)
  { code: 'CKS', name: 'Certified Kubernetes Security Specialist', issuer: 'The Linux Foundation' },
];

export const OTHER_CERTS: Cert[] = [
  {
    code: 'ML',
    name: 'Machine Learning Specialization',
    issuer: 'DeepLearning.AI & Stanford University',
    logo: deeplearningAi,
    // Points at the program page for now. Swap in your Coursera verification link
    // (coursera.org/account/accomplishments/specialization/...) when you have it.
    url: 'https://www.coursera.org/specializations/machine-learning-introduction',
  },
];
