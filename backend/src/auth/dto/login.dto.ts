import { IsEmail, IsString, Length, MinLength } from 'class-validator';

export class LoginDto {
  @IsEmail() email!: string;
  @IsString() @MinLength(10) @Length(10, 128) password!: string;
  @IsString() @Length(3, 60) tenantSlug!: string;
}
