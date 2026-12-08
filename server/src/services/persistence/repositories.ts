// Type-only dependency: importing this contract never loads node:sqlite or local files.
// Domain implementations are separate from transport; preserve existing API shapes.
type AsyncMethods<T, K extends keyof T> = {
  [P in K]: T[P] extends (...args: infer A) => infer R ? (...args: A) => Promise<Awaited<R>> : never;
};
export type UserRepository = AsyncMethods<typeof import('../usersStore.js'),
  'getUser' | 'userCount' | 'getUserByToken' | 'createUserIfAbsent' |
  'upgradePlaceholder' | 'rotateToken' | 'setPassHash' | 'mergeProfile' |
  'addSample' | 'removeSample' | 'setRecords' | 'cleanupExpiredDemoGuests'>;
export type DivinationRepository = AsyncMethods<typeof import('../divineStore.js'),
  'createDivination' | 'getDivination' | 'attachReport' | 'markAiFailed' |
  'listDivinations' | 'deleteDivination'>;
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
