export interface Entry {
  readonly title: string;
  readonly url: string;
  readonly text?: string;
  readonly start?: number;
  readonly episodeId?: string;
}

export interface Section {
  readonly title: string;
  readonly entries: readonly Entry[];
}

export interface Recording {
  readonly guid?: string;
  readonly id: string;
  readonly title: string;
  readonly publishedAt: number;
  readonly duration: number;
  readonly audio: string;
  readonly video?: string;
  readonly watch?: {
    readonly playback: string;
    readonly poster: string;
    readonly uploadedAt: number;
    readonly captions?: string;
  };
  readonly thumbnail?: string;
  readonly transcripts: readonly Entry[];
  readonly chapters?: string;
}

export interface Page {
  readonly path: string;
  readonly url: string;
  readonly title: string;
  readonly description: string;
  readonly kind:
    | "show"
    | "episode"
    | "transcript"
    | "guest"
    | "interest"
    | "reference"
    | "index"
    | "search";
  readonly sections: readonly Section[];
  readonly recordings: readonly Recording[];
}

export interface Library {
  readonly slug?: string;
  readonly podcastGuid?: string;
  readonly generation: number;
  readonly origin: string;
  readonly title: string;
  readonly author: string;
  readonly language: string;
  readonly rss: string;
  readonly cover: string;
  readonly subject?: string;
  readonly thumbnail?: string;
  readonly pages: readonly Page[];
}
