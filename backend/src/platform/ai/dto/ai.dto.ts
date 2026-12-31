import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min, MinLength, ValidateNested } from 'class-validator';

export class AiMessageDto {
  @IsIn(['user', 'assistant']) role!: 'user' | 'assistant';
  @IsString() @MinLength(1) @MaxLength(4000) content!: string;
}

export class AiChatDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(30) @ValidateNested({ each: true }) @Type(() => AiMessageDto) messages!: AiMessageDto[];
}

export class ListProposalsDto {
  @IsOptional() @IsIn(['PENDING', 'APPROVED', 'REJECTED', 'EXPIRED', 'FAILED']) status?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(50) take?: number;
}
