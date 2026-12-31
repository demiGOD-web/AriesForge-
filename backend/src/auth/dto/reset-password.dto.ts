import { IsString, Length, Matches } from 'class-validator';
export class ResetPasswordDto {
  @IsString() @Length(40, 256) token!: string;
  @IsString() @Length(12, 128) @Matches(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9]).+$/, { message: 'Password must include upper, lower, numeric and special characters' }) newPassword!: string;
}
