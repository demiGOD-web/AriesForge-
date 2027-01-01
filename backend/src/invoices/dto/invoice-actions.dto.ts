import { IsOptional, IsString, Length } from 'class-validator';
export class IssueInvoiceDto { @IsOptional() @IsString() taxConfigurationId?: string; }
export class VoidInvoiceDto { @IsString() @Length(1, 300) reason!: string; }
