import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { IsString, MinLength } from 'class-validator';

import { Auth } from '../../decorators';
import { BackupService } from './backup.service';
import { BackupFilesService } from './files/backup-files.service';
import { BackupLookupService } from './lookup/backup-lookup.service';
import { type BackupMode, type SourceGroup } from './types';

class BackupFileChecksumDto {
  @IsString()
  @MinLength(1)
  relativePath!: string;
}

@Controller('admin/backup')
@ApiTags('admin/backup')
export class BackupController {
  constructor(
    private readonly backupService: BackupService,
    private readonly backupFiles: BackupFilesService,
    private readonly backupLookup: BackupLookupService,
  ) {}

  @Post('runs')
  @HttpCode(HttpStatus.ACCEPTED)
  @Auth()
  triggerRun(
    @Query('mode') modeRaw?: string,
    @Query('groups') groupsRaw?: string,
    @Query('databases') databasesRaw?: string,
  ) {
    const mode: BackupMode =
      modeRaw === 'full'
        ? 'full'
        : modeRaw === 'logical'
          ? 'logical'
          : 'incremental';
    const sourceGroups = this.parseGroups(groupsRaw);
    const databases = this.parseDatabases(databasesRaw);

    return this.backupService.triggerRun({
      trigger: 'manual',
      mode,
      sourceGroups,
      databases,
    });
  }

  @Post('runs/:runId/cancel')
  @HttpCode(HttpStatus.OK)
  @Auth()
  cancelRun(@Param('runId') runId: string) {
    return this.backupService.cancelRun(runId);
  }

  @Post('runs/:runId/resume')
  @HttpCode(HttpStatus.ACCEPTED)
  @Auth()
  resumeRun(@Param('runId') runId: string) {
    return this.backupService.resumeRun(runId);
  }

  @Get('queue')
  @Auth()
  getQueue() {
    return this.backupService.getQueueSnapshot();
  }

  @Post('queue/cancel-all-queued')
  @HttpCode(HttpStatus.OK)
  @Auth()
  cancelAllQueued() {
    return this.backupService.cancelAllQueued();
  }

  @Get('runs')
  @Auth()
  listRuns(@Query('limit') limit?: string) {
    const take = limit ? Number.parseInt(limit, 10) : 50;

    return this.backupService.listRuns(
      Number.isFinite(take) && take > 0 ? take : 50,
    );
  }

  @Get('runs/:runId')
  @Auth()
  getRun(@Param('runId') runId: string) {
    return this.backupService.getRun(runId);
  }

  @Get('sources')
  @Auth()
  listSources() {
    return this.backupService.listSources();
  }

  @Get('zones')
  @Auth()
  getZones() {
    return this.backupService.getZones();
  }

  @Get('restore-plan')
  @Auth()
  getRestorePlan(@Query('database') database = 'produce') {
    return this.backupService.getRestorePlan(database);
  }

  @Get('lookup')
  @Auth()
  lookup(
    @Query('q') q?: string,
    @Query('compareLive') compareLiveRaw?: string,
  ) {
    if (!q?.trim()) {
      throw new BadRequestException('Query parameter q is required');
    }

    const compareLive = !['0', 'false', 'no', 'off'].includes(
      String(compareLiveRaw ?? 'true')
        .trim()
        .toLowerCase(),
    );

    return this.backupLookup.lookupPatientHistory(q.trim(), compareLive);
  }

  @Get('files/tree')
  @Auth()
  getFilesTree() {
    return this.backupFiles.getTree();
  }

  @Get('folders')
  @Auth()
  listFolders() {
    return this.backupFiles.listFolders();
  }

  @Get('files')
  @Auth()
  listFiles(
    @Query('date') date?: string,
    @Query('database') database?: string,
  ) {
    return this.backupFiles.listFiles({ date, database });
  }

  @Post('files/checksum')
  @Auth()
  @HttpCode(HttpStatus.OK)
  computeChecksum(@Body() body: BackupFileChecksumDto) {
    return this.backupFiles.computeChecksum(body.relativePath);
  }

  private parseGroups(raw?: string): SourceGroup[] | undefined {
    if (!raw?.trim()) {
      return undefined;
    }

    const allowed = new Set<SourceGroup>(['HIS', 'EMR', 'BADL', 'LIS', 'PACS']);
    const groups = raw
      .split(',')
      .map((part) => part.trim().toUpperCase())
      .filter((part): part is SourceGroup => allowed.has(part as SourceGroup));

    return groups.length > 0 ? groups : undefined;
  }

  private parseDatabases(raw?: string): string[] | undefined {
    if (!raw?.trim()) {
      return undefined;
    }

    const databases = raw
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean);

    return databases.length > 0 ? databases : undefined;
  }
}
