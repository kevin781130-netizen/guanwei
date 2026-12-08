// No runtime imports: portable contract; local legacy stores remain unchanged.
import type { UserRepository } from './userRepository.js';
import type { DivinationRepository } from './divinationRepository.js';
export type { UserRepository, DivinationRepository };
type AsyncMethods<T, K extends keyof T> = {
  [P in K]: T[P] extends (...args: infer A) => infer R ? (...args: A) => Promise<Awaited<R>> : never;
};
export type RitualRepository = AsyncMethods<typeof import('../ritualStore.js'),
  'getRitual' | 'getRitualByRequest' | 'createRitual' | 'claimNextStage' |
  'completeStage' | 'failStage' | 'executeStoredRitual' |
  'claimRitualInterpretation' | 'completeRitualInterpretation' |
  'failRitualInterpretation' | 'listRituals' | 'claimAdaptiveReasoning' |
  'completeAdaptiveReasoning' | 'recoverRitual' | 'ownsInterpretationClaim'>;
export interface AsyncRepositories {
  users: UserRepository;
  divinations: DivinationRepository;
  rituals: RitualRepository;
}
