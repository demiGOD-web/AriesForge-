import { IsEmail, IsEnum, IsString, Length, MinLength } from 'class-validator';
import { UserRole } from '@prisma/client';
export class CreateUserDto {
  @IsEmail() email!: string;
  @IsString() @Length(1, 80) firstName!: string;
  @IsString() @Length(1, 80) lastName!: string;
  @IsString() @MinLength(12) @Length(12, 128) initialPassword!: string;
  @IsEnum(UserRole) role!: UserRole;
}
