import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsDateString, IsIn, IsNumber, IsString, Max, MaxLength, Min, ValidateNested } from 'class-validator';

export class PayrollLineInputDto {
  @IsString() employeeId!: string;
  @IsIn(['EARNING', 'DEDUCTION', 'EMPLOYER_CONTRIBUTION']) lineType!: 'EARNING' | 'DEDUCTION' | 'EMPLOYER_CONTRIBUTION';
  @IsString() @MaxLength(50) code!: string;
  @IsString() @MaxLength(180) description!: string;
  @Type(() => Number) @IsNumber({ maxDecimalPlaces: 6 }) @Min(0.000001) @Max(99999999999999) amount!: number;
}
export class CreatePayrollRunDto {
  @IsString() branchId!: string;
  @IsDateString() periodStart!: string;
  @IsDateString() periodEnd!: string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(500) @ValidateNested({ each: true }) @Type(() => PayrollLineInputDto) lines!: PayrollLineInputDto[];
}
