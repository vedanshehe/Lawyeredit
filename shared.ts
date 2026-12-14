export const topics = ['Engineering', 'Workplace', 'Technology', 'Public policy'] as const;
export const stances = ['For', 'Against', 'Question'] as const;
export const stages = ['Interested', 'Applied', 'Interviewing', 'Offer', 'Closed'] as const;

export type User = { id: number; username: string };
export type Debate = {
  id: number; title: string; body: string; topic: typeof topics[number]; author: string; authorId: number;
  createdAt: string; score: number; argumentCount: number; saved: number; vote: number;
};
export type Argument = {
  id: number; body: string; stance: typeof stances[number]; author: string;
  createdAt: string; parentId: number | null;
};
export type Application = {
  id: number; company: string; role: string; stage: typeof stages[number];
  link: string; deadline: string; notes: string;
};
