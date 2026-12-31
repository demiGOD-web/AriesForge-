import { IsString, Length } from 'class-validator';
export class RefreshTokenDto { @IsString() @Length(40, 512) refreshToken!: string; }
