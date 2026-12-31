import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsString, MaxLength, MinLength } from 'class-validator';

export class AcceptLegalDto {
  /** Must be true. The checkbox is not enough on its own: the server also checks the version ids below. */
  @IsBoolean() agree!: boolean;
  /** Full name of the person agreeing (they may be agreeing for their company). */
  @IsString() @MinLength(2) @MaxLength(80) acceptedName!: string;
  /** The document versions the screen showed. Must include every version still waiting for this user. */
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(10) @IsString({ each: true }) @MaxLength(40, { each: true }) documentVersionIds!: string[];
}
