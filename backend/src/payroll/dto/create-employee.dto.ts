import { IsDateString, IsEmail, IsOptional, IsString, Length, Matches, MaxLength, IsNumber, Max, Min } from 'class-validator';
import { Type } from 'class-transformer';

export class CreateEmployeeDto {
  @IsString() branchId!: string;
  @IsString() @MaxLength(40) employeeNumber!: string;
  @IsString() @MaxLength(100) firstName!: string;
  @IsString() @MaxLength(100) lastName!: string;
  @IsOptional() @IsEmail() email?: string;
  @IsOptional() @IsString() phone?: string;
  @Matches(/^[A-Z]{2}$/) countryCode!: string;
  @IsOptional() @IsString() jobTitle?: string;
  @IsDateString() hireDate!: string;
  @Type(() => Number) @IsNumber({ maxDecimalPlaces: 6 }) @Min(0) @Max(99999999999999) salaryAmount!: number;
  @Matches(/^[A-Z]{3}$/) salaryCurrencyCode!: string;
}
