using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace PartyPlatform.Migrations
{
    /// <inheritdoc />
    public partial class SimulatedCallQueue : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<DateTimeOffset>(
                name: "VoiceCallConsentAt",
                table: "Voters",
                type: "timestamp with time zone",
                nullable: true);

            migrationBuilder.AddColumn<bool>(
                name: "HasCallQueue",
                table: "TestCallBatches",
                type: "boolean",
                nullable: false,
                defaultValue: false);

            migrationBuilder.CreateTable(
                name: "TestCallJobs",
                columns: table => new
                {
                    BatchId = table.Column<Guid>(type: "uuid", nullable: false),
                    Position = table.Column<int>(type: "integer", nullable: false),
                    Outcome = table.Column<string>(type: "text", nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_TestCallJobs", x => new { x.BatchId, x.Position });
                    table.ForeignKey(
                        name: "FK_TestCallJobs_TestCallBatches_BatchId",
                        column: x => x.BatchId,
                        principalTable: "TestCallBatches",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                });

            migrationBuilder.CreateIndex(
                name: "IX_TestCallJobs_Pending",
                table: "TestCallJobs",
                columns: new[] { "BatchId", "Position" },
                filter: "\"Outcome\" IS NULL");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "TestCallJobs");

            migrationBuilder.DropColumn(
                name: "VoiceCallConsentAt",
                table: "Voters");

            migrationBuilder.DropColumn(
                name: "HasCallQueue",
                table: "TestCallBatches");
        }
    }
}
