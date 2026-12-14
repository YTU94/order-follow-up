export type FollowSide = "long" | "short";

export type FollowMark = {
  traderId: string;
  symbol: string;
  side: FollowSide;
  price: number;
  at: string;
  stale: boolean;
};

export type SimulatedFollow = {
  id: string;
  traderId: string;
  symbol: string;
  side: FollowSide;
  entryPrice: number;
  virtualMargin: number;
  notifyOnExit: boolean;
  status: "OPEN" | "CLOSED";
  createdAt: string;
  closedAt: string | null;
  exitPrice: number | null;
};

export type FollowCount = Pick<FollowMark, "traderId" | "symbol" | "side"> & { count: number };

export type FollowOverview = {
  signedIn: boolean;
  telegramBound: boolean;
  telegramActive: boolean;
  follows: SimulatedFollow[];
  nextCursor?: string;
};
