import { IsEmail, IsString, Matches, MaxLength, MinLength } from 'class-validator';
export class PlatformLoginDto {
  @IsEmail() @MaxLength(254) email!: string;
  @IsString() @MinLength(1) @MaxLength(200) password!: string;
  /** 6-digit code from the authenticator app. Always required. */
  @IsString() @Matches(/^\d{6}$/, { message: 'totp must be the 6-digit authenticator code' }) totp!: string;
}
