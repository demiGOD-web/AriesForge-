import { IsBoolean } from 'class-validator';
export class AssistantSettingDto { @IsBoolean() enabled!: boolean; }
