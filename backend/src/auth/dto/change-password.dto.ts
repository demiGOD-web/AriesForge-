import { IsString, Length, Matches } from 'class-validator';
export class ChangePasswordDto {
  @IsString() @Length(8, 128) currentPassword!: string;
  @IsString() @Length(12, 128) @Matches(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9]).+$/, { message: 'New password must include upper, lower, numeric and special characters' }) newPassword!: string;
}
