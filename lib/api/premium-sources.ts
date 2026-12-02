import type { VideoSource } from '@/lib/types';
import { ADULT_SOURCES } from './adult-sources';

/**
 * Built-in premium sources.
 *
 * KVideo keeps adult content in a separate bucket (`premiumSources`) so the
 * normal homepage search never mixes it with mainstream sources.  The
 * `/premium` page and the homepage "成人内容" tag group read from here.
 */
export const PREMIUM_SOURCES: VideoSource[] = [...ADULT_SOURCES];
