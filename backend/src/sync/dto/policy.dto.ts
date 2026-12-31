import { IsNumber, Max, Min } from 'class-validator';

export class UpdatePolicyDto {
  /** Differences worth this much or less are marked "small". 0 turns it off. */
  @IsNumber({ allowNaN: false, allowInfinity: false, maxDecimalPlaces: 6 }) @Min(0) @Max(1_000_000_000_000) smallLimit!: number;
  /** Differences worth more than this need someone with finance rights. 0 turns it off. */
  @IsNumber({ allowNaN: false, allowInfinity: false, maxDecimalPlaces: 6 }) @Min(0) @Max(1_000_000_000_000) financeLimit!: number;
}
