import { ShowSlug } from "../src/Podcast/Podcast.id.ts";
import { EpisodeId, MediaKey, ReleaseId } from "../src/Podcast/Values.ts";
import type { Episode, ShowSettings } from "../src/Podcast/Values.ts";

export const slug = ShowSlug.make("tone-show");

export const settings: typeof ShowSettings.Type = {
  title: "Tone Show",
  description: "A thirty second tone, for testing.",
  author: "Ratcast",
  ownerName: "Ratcast Operator",
  ownerEmail: ["operator", "example.test"].join(String.fromCodePoint(64)),
  language: "en",
  category: "Technology",
  subcategory: null,
  explicit: false,
  type: "episodic",
  coverKey: MediaKey.make("cover.png"),
  coverType: "image/png",
  podcastGuid: "8e7f3b5c-5d47-5c8e-9d2a-1f6e6e0b7a11",
  publicBase: "https://ratcast.example.test",
};

export const episode: typeof Episode.Type = {
  id: EpisodeId.make("ep-1"),
  guid: "tone-show-ep-1",
  title: "Episode one",
  notes: "A tone.",
  audioKey: MediaKey.make("ep-1/audio.mp3"),
  audioType: "audio/mpeg",
  length: 120_000,
  duration: 30,
  explicit: false,
  type: "full",
};

export const releaseId = ReleaseId.make("r-1");
