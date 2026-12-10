import React from 'react';
import { InfoTip } from '@/components/InfoTip';
import { ErrorNotice } from '@/components/ErrorNotice';
import { FIELD_INPUT, FIELD_INPUT_FOCUSABLE, FieldLabel } from '@/components/ui/FormDialog';
import { CONCEPTS } from '@/lib/concepts';
import { testErrorId, testErrorProps, type FieldTestErrors } from '@/lib/connectionCause';
import { MASKED_SECRET, type TapCatalogState } from '@/lib/singerTap';
import {
  FEDERATED_REPOSITORY_NOTE,
  ICEBERG_STORAGE_PROVIDERS_OFFERED,
  OBJECT_STORAGE_NOTE,
  OBJECT_STORAGE_PROVIDERS,
  type RepositoryForm,
} from '@/lib/repositoryKinds';
import type { RelationalEngineInfo, SingerTapInfo } from '@/services/types';
import { engineCanIngest, engineScansLive, relationalIngestionModes } from '@/lib/enrolment';

/**
 * One repository kind's fields in the register/edit dialog. Each reads its slice of the form and
 * reports a change as a patch; the dialog holds the one form and marks it edited from the change
 * events these fields' controls bubble to it.
 */
interface KindFieldsProps<K extends keyof RepositoryForm> {
  values: Pick<RepositoryForm, K>;
  patch: (change: Partial<RepositoryForm>) => void;
  disabled: boolean;
  /** The inputs the last failed connection test named, and its sentence; null when none. */
  testErrors?: FieldTestErrors | null;
}

/** An input a failed test names takes the error colour; the sentence under it says why. */
const INPUT = `${FIELD_INPUT} aria-invalid:border-error`;

/** The failed test's sentence, under the first input it names. */
const FieldTestError: React.FC<{ id: string; errors?: FieldTestErrors | null }> = ({ id, errors }) =>
  errors?.inputIds[0] === id ? (
    <p id={testErrorId(id)} className="font-mono text-[10.5px] leading-relaxed text-error" data-testid="repo-field-test-error">
      {errors.sentence}
    </p>
  ) : null;

export const RelationalFields: React.FC<KindFieldsProps<
  'engine' | 'host' | 'port' | 'database' | 'schema' | 'username' | 'password' | 'federated'
> & {
  /** The server's engines, or null while they load (or could not be read). */
  engines: RelationalEngineInfo[] | null;
}> = ({ values, patch, disabled, engines, testErrors }) => {
  const { engine, host, port, database, schema, username, password, federated } = values;
  /** The selected engine's published capability, or null while the list is loading. */
  const selectedEngine = engines?.find((e) => e.id === engine) ?? null;

  const onEngineChange = (newEngine: string) => {
    // The port a database listens on is a property of the engine, so the engine owns it. This
    // was a hardcoded ladder that a new engine had to remember to extend.
    const known = engines?.find((e) => e.id === newEngine);
    patch(known ? { engine: newEngine, port: known.defaultPort } : { engine: newEngine });
  };

  return (
    <>
      <p
        className="font-mono text-[10px] leading-relaxed text-muted-foreground"
        data-testid="repo-relational-ingestion-hint"
      >
        {/* Per selected engine, not a fixed sentence. The fixed one named PostgreSQL as
            the only table import, which stopped being true the moment the generic JDBC
            extract shipped — and nothing would have flagged it. */}
        Ingestion: {relationalIngestionModes(selectedEngine).join(', ')}.
      </p>

      <div className="grid grid-cols-12 gap-3 pt-2 border-t border-border/40">
        <div className="col-span-5 space-y-1">
          <FieldLabel htmlFor="repoEngine">
            Engine
          </FieldLabel>
          <select
            id="repoEngine"
            {...testErrorProps('repoEngine', testErrors)}
            value={engine}
            onChange={(e) => onEngineChange(e.target.value)}
            disabled={disabled}
            className="w-full rounded border border-border bg-background px-3 py-2 font-mono text-sm text-foreground focus:outline-none focus:ring-1 focus:ring-primary aria-invalid:border-error"
          >
            {/* Server-published. Engines that cannot move a row say so here rather than
                after a user has filled in credentials and waited for a bootstrap. */}
            {(engines ?? []).map((e) => (
              <option key={e.id} value={e.id}>
                {e.displayName}
                {engineCanIngest(e) ? '' : ' — connect only'}
              </option>
            ))}
            {engines === null && <option value={engine}>{engine}</option>}
          </select>
          <FieldTestError id="repoEngine" errors={testErrors} />
        </div>

        <div className="col-span-4 space-y-1">
          <FieldLabel htmlFor="repoHost">
            Host
          </FieldLabel>
          <input
            id="repoHost"
            {...testErrorProps('repoHost', testErrors)}
            type="text"
            value={host}
            onChange={(e) => patch({ host: e.target.value })}
            disabled={disabled}
            placeholder="db.example.org"
            data-testid="repo-host-input"
            className={INPUT}
          />
          <FieldTestError id="repoHost" errors={testErrors} />
        </div>

        <div className="col-span-3 space-y-1">
          <FieldLabel htmlFor="repoPort">
            Port
          </FieldLabel>
          <input
            id="repoPort"
            {...testErrorProps('repoPort', testErrors)}
            type="number"
            value={port}
            onChange={(e) => patch({ port: parseInt(e.target.value) || 0 })}
            disabled={disabled}
            data-testid="repo-port-input"
            className={INPUT}
          />
          <FieldTestError id="repoPort" errors={testErrors} />
        </div>

        <div className="col-span-6 space-y-1">
          <FieldLabel htmlFor="repoDatabase">
            Database Name
          </FieldLabel>
          <input
            id="repoDatabase"
            {...testErrorProps('repoDatabase', testErrors)}
            type="text"
            value={database}
            onChange={(e) => patch({ database: e.target.value })}
            disabled={disabled}
            placeholder="e.g. aran"
            data-testid="repo-database-input"
            className={INPUT}
          />
          <FieldTestError id="repoDatabase" errors={testErrors} />
        </div>

        <div className="col-span-6 space-y-1">
          <FieldLabel htmlFor="repoSchema">
            Schema
          </FieldLabel>
          <input
            id="repoSchema"
            {...testErrorProps('repoSchema', testErrors)}
            type="text"
            value={schema}
            onChange={(e) => patch({ schema: e.target.value })}
            disabled={disabled}
            placeholder="public"
            data-testid="repo-schema-input"
            className={INPUT}
          />
          <FieldTestError id="repoSchema" errors={testErrors} />
        </div>

        <div className="col-span-6 space-y-1">
          <FieldLabel htmlFor="repoUsername">
            Username
          </FieldLabel>
          <input
            id="repoUsername"
            {...testErrorProps('repoUsername', testErrors)}
            type="text"
            value={username}
            onChange={(e) => patch({ username: e.target.value })}
            disabled={disabled}
            placeholder="postgres"
            data-testid="repo-username-input"
            className={INPUT}
          />
          <FieldTestError id="repoUsername" errors={testErrors} />
        </div>

        <div className="col-span-6 space-y-1">
          <FieldLabel htmlFor="repoPassword">
            Password
          </FieldLabel>
          <input
            id="repoPassword"
            {...testErrorProps('repoPassword', testErrors)}
            type="password"
            value={password}
            onChange={(e) => patch({ password: e.target.value })}
            disabled={disabled}
            data-testid="repo-password-input"
            className={INPUT}
          />
          <FieldTestError id="repoPassword" errors={testErrors} />
        </div>

        {engineScansLive(engine, engines) && (
          <div className="col-span-12 space-y-1 pt-2">
            <label htmlFor="repoFederated" className="flex items-center gap-2 font-mono text-sm text-foreground cursor-pointer">
              <input
                id="repoFederated"
                data-testid="repo-federated-input"
                type="checkbox"
                checked={federated}
                onChange={(e) => patch({ federated: e.target.checked })}
                disabled={disabled}
                className="rounded border-border text-primary focus:ring-primary bg-background"
              />
              <span>Federated Execution</span>
              <InfoTip text={CONCEPTS.federation} label="federated execution" />
            </label>
            <p className="font-mono text-[10px] text-muted-foreground ml-6 leading-tight">
              {FEDERATED_REPOSITORY_NOTE}
            </p>
          </div>
        )}
      </div>
    </>
  );
};

/**
 * The S3-style keys and region, as object storage and an Iceberg catalog's data plane both take
 * them — the same form state, so switching between the two kinds carries typed keys across. The
 * ids are `${idPrefix}Access`, `${idPrefix}Secret` and `${idPrefix}Region`.
 */
const S3KeyFields: React.FC<KindFieldsProps<'accessKey' | 'secretKey' | 'region'> & {
  idPrefix: string;
  regionPlaceholder?: string;
}> = ({ values, patch, disabled, idPrefix, regionPlaceholder, testErrors }) => (
  <>
    <div className="grid grid-cols-2 gap-3">
      <div className="space-y-1">
        <FieldLabel htmlFor={`${idPrefix}Access`}>
          Access Key / ID
        </FieldLabel>
        <input
          id={`${idPrefix}Access`}
          {...testErrorProps(`${idPrefix}Access`, testErrors)}
          type="text"
          value={values.accessKey}
          onChange={(e) => patch({ accessKey: e.target.value })}
          disabled={disabled}
          className={INPUT}
        />
        <FieldTestError id={`${idPrefix}Access`} errors={testErrors} />
      </div>

      <div className="space-y-1">
        <FieldLabel htmlFor={`${idPrefix}Secret`}>
          Secret Key
        </FieldLabel>
        <input
          id={`${idPrefix}Secret`}
          {...testErrorProps(`${idPrefix}Secret`, testErrors)}
          type="password"
          value={values.secretKey}
          onChange={(e) => patch({ secretKey: e.target.value })}
          disabled={disabled}
          className={INPUT}
        />
        <FieldTestError id={`${idPrefix}Secret`} errors={testErrors} />
      </div>
    </div>

    <div className="w-1/2 space-y-1">
      <FieldLabel htmlFor={`${idPrefix}Region`}>
        Region
      </FieldLabel>
      <input
        id={`${idPrefix}Region`}
        {...testErrorProps(`${idPrefix}Region`, testErrors)}
        type="text"
        value={values.region}
        onChange={(e) => patch({ region: e.target.value })}
        disabled={disabled}
        placeholder={regionPlaceholder}
        className={INPUT}
      />
      <FieldTestError id={`${idPrefix}Region`} errors={testErrors} />
    </div>
  </>
);

export const ObjectStorageFields: React.FC<KindFieldsProps<
  'provider' | 'bucketName' | 'endpoint' | 'accessKey' | 'secretKey' | 'region'
>> = ({ values, patch, disabled, testErrors }) => (
  <div className="space-y-3 pt-2 border-t border-border/40">
    <p
      className="font-mono text-[10px] leading-relaxed text-muted-foreground"
      data-testid="repo-object-storage-note"
    >
      {OBJECT_STORAGE_NOTE}
    </p>
    <div className="grid grid-cols-2 gap-3">
      <div className="space-y-1">
        <FieldLabel htmlFor="repoProvider">
          Cloud Provider
        </FieldLabel>
        <select
          id="repoProvider"
          {...testErrorProps('repoProvider', testErrors)}
          value={values.provider}
          onChange={(e) => patch({ provider: e.target.value })}
          disabled={disabled}
          className={INPUT}
        >
          {OBJECT_STORAGE_PROVIDERS.map((p) => (
            <option key={p.value} value={p.value}>{p.label}</option>
          ))}
        </select>
        <FieldTestError id="repoProvider" errors={testErrors} />
      </div>

      <div className="space-y-1">
        <FieldLabel htmlFor="repoBucket">
          Bucket Name
        </FieldLabel>
        <input
          id="repoBucket"
          {...testErrorProps('repoBucket', testErrors)}
          type="text"
          value={values.bucketName}
          onChange={(e) => patch({ bucketName: e.target.value })}
          disabled={disabled}
          placeholder="my-aran-lake"
          className={INPUT}
        />
        <FieldTestError id="repoBucket" errors={testErrors} />
      </div>
    </div>

    <div className="space-y-1">
      <FieldLabel htmlFor="repoEndpoint">
        Custom Endpoint (optional)
      </FieldLabel>
      <input
        id="repoEndpoint"
        {...testErrorProps('repoEndpoint', testErrors)}
        type="text"
        value={values.endpoint}
        onChange={(e) => patch({ endpoint: e.target.value })}
        disabled={disabled}
        placeholder="e.g. http://localhost:9000 (MinIO)"
        className={INPUT}
      />
      <FieldTestError id="repoEndpoint" errors={testErrors} />
    </div>

    <S3KeyFields idPrefix="repo" values={values} patch={patch} disabled={disabled} regionPlaceholder="us-east-1" testErrors={testErrors} />
  </div>
);

export const IcebergCatalogFields: React.FC<KindFieldsProps<
  'catalogUri' | 'warehouse' | 'catalogToken' | 'provider' | 'endpoint' | 'accessKey' | 'secretKey' | 'region'
>> = ({ values, patch, disabled, testErrors }) => (
  <div className="space-y-3 pt-2 border-t border-border/40">
    <div className="space-y-1">
      <FieldLabel htmlFor="repoCatalogUri">
        Catalog URI
      </FieldLabel>
      <input
        id="repoCatalogUri"
        {...testErrorProps('repoCatalogUri', testErrors)}
        type="text"
        value={values.catalogUri}
        onChange={(e) => patch({ catalogUri: e.target.value })}
        disabled={disabled}
        placeholder="e.g. https://polaris.example/api/catalog"
        className={INPUT}
      />
      <FieldTestError id="repoCatalogUri" errors={testErrors} />
    </div>

    <div className="grid grid-cols-2 gap-3">
      <div className="space-y-1">
        <FieldLabel htmlFor="repoWarehouse">
          Warehouse (optional)
        </FieldLabel>
        <input
          id="repoWarehouse"
          {...testErrorProps('repoWarehouse', testErrors)}
          type="text"
          value={values.warehouse}
          onChange={(e) => patch({ warehouse: e.target.value })}
          disabled={disabled}
          className={INPUT}
        />
        <FieldTestError id="repoWarehouse" errors={testErrors} />
      </div>

      <div className="space-y-1">
        <FieldLabel htmlFor="repoCatalogToken">
          Catalog Bearer Token (optional)
        </FieldLabel>
        <input
          id="repoCatalogToken"
          {...testErrorProps('repoCatalogToken', testErrors)}
          type="password"
          value={values.catalogToken}
          onChange={(e) => patch({ catalogToken: e.target.value })}
          disabled={disabled}
          className={INPUT}
        />
        <FieldTestError id="repoCatalogToken" errors={testErrors} />
      </div>
    </div>

    <p className="font-mono text-[10px] uppercase tracking-widest text-muted-foreground pt-1">
      Data-plane storage credentials (for the files the catalog points at)
    </p>

    <div className="grid grid-cols-2 gap-3">
      <div className="space-y-1">
        <FieldLabel htmlFor="repoIceProvider">
          Storage Provider
        </FieldLabel>
        <select
          id="repoIceProvider"
          {...testErrorProps('repoIceProvider', testErrors)}
          value={values.provider}
          onChange={(e) => patch({ provider: e.target.value })}
          disabled={disabled}
          className={INPUT}
        >
          {ICEBERG_STORAGE_PROVIDERS_OFFERED.map((p) => (
            <option key={p.value} value={p.value}>{p.label}</option>
          ))}
        </select>
        <FieldTestError id="repoIceProvider" errors={testErrors} />
      </div>

      <div className="space-y-1">
        <FieldLabel htmlFor="repoIceEndpoint">
          Storage Endpoint (optional)
        </FieldLabel>
        <input
          id="repoIceEndpoint"
          {...testErrorProps('repoIceEndpoint', testErrors)}
          type="text"
          value={values.endpoint}
          onChange={(e) => patch({ endpoint: e.target.value })}
          disabled={disabled}
          placeholder="e.g. http://localhost:9000 (MinIO)"
          className={INPUT}
        />
        <FieldTestError id="repoIceEndpoint" errors={testErrors} />
      </div>
    </div>

    <S3KeyFields idPrefix="repoIce" values={values} patch={patch} disabled={disabled} testErrors={testErrors} />
  </div>
);

export const SingerTapFields: React.FC<KindFieldsProps<'tapId' | 'tapConfig'> & {
  taps: SingerTapInfo[] | null;
  tapState: TapCatalogState;
  tapsError: unknown;
  onRetry: () => void;
}> = ({ values, patch, disabled, taps, tapState, tapsError, onRetry, testErrors }) => {
  const { tapId, tapConfig } = values;
  /** The tap currently selected, or null while the catalogue is loading or none is chosen. */
  const selectedTap = taps?.find((t) => t.id === tapId) ?? null;

  return (
    <div className="space-y-3 pt-2 border-t border-border/40">
      {/* An empty catalogue is a real answer, and the controller's own rule is to say the
          feature is off rather than render an empty dropdown: a tap is an executable the
          OPERATOR installs and allowlists, so nothing a user does here can add one. */}
      {tapState === 'error' ? (
        <ErrorNotice
          compact
          testId="repo-singer-load-error"
          title="Could not load the Singer taps"
          error={tapsError}
          onRetry={onRetry}
        />
      ) : tapState === 'off' ? (
        <p
          className="font-mono text-[10px] leading-relaxed text-muted-foreground"
          data-testid="repo-singer-disabled"
        >
          No Singer taps are configured on this Aran instance, so this source type is off. A tap is
          a program the server operator installs and allowlists under
          <span className="text-foreground"> aran.singer.taps</span> — ask whoever runs
          this instance to add one.
        </p>
      ) : (
        <>
          <div className="space-y-1">
            <FieldLabel htmlFor="repoTap">
              Tap
            </FieldLabel>
            <select
              id="repoTap"
              {...testErrorProps('repoTap', testErrors)}
              value={tapId}
              // Settings belong to a tap, so switching taps discards them rather than carrying
              // values a different tap would refuse as unknown keys.
              onChange={(e) => patch({ tapId: e.target.value, tapConfig: {} })}
              disabled={disabled || tapState === 'loading'}
              data-testid="repo-tap-select"
              className={`${FIELD_INPUT_FOCUSABLE} aria-invalid:border-error`}
            >
              <option value="">
                {tapState === 'loading' ? 'loading taps…' : 'Select a tap…'}
              </option>
              {(taps ?? []).map((t) => (
                <option key={t.id} value={t.id}>{t.label}</option>
              ))}
            </select>
            <FieldTestError id="repoTap" errors={testErrors} />
          </div>

          {/* Rendered from the tap's own declared keys — never a fixed field list, which
              would go stale the moment an operator allowlists a different tap. */}
          {selectedTap?.configKeys.map((key) => {
            const secret = selectedTap.secretKeys.includes(key);
            return (
              <div key={key} className="space-y-1">
                <FieldLabel htmlFor={`repoTapConfig-${key}`}>
                  {key}{secret ? ' (secret)' : ''}
                </FieldLabel>
                <input
                  id={`repoTapConfig-${key}`}
                  {...testErrorProps(`repoTapConfig-${key}`, testErrors)}
                  type={secret ? 'password' : 'text'}
                  value={tapConfig[key] ?? ''}
                  onChange={(e) => patch({ tapConfig: { ...tapConfig, [key]: e.target.value } })}
                  disabled={disabled}
                  data-testid={`repo-tap-config-${key}`}
                  className={INPUT}
                />
                <FieldTestError id={`repoTapConfig-${key}`} errors={testErrors} />
                {secret && tapConfig[key] === MASKED_SECRET && (
                  <p className="font-mono text-[10px] text-muted-foreground">
                    Stored value kept. Type a new one to replace it.
                  </p>
                )}
              </div>
            );
          })}
        </>
      )}
    </div>
  );
};
