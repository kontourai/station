/** Private facts for comparing a retained request with the owning Station.
 * An epoch or generation alone never authorizes an action. */
export interface SharedComputeGeneration {
  readonly epoch: string;
  readonly kind: 'agent' | 'provider';
  readonly subject: string;
  readonly generation: number;
  readonly digest: string;
}
