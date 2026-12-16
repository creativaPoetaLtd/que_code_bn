"use strict";

/**
 * Payment requests: when the payer was warned that the request expires within a day.
 * Set once, so the warning is sent exactly once even across job runs and instances.
 */
module.exports = {
  up: async (queryInterface, Sequelize) => {
    const tables = await queryInterface.showAllTables();
    if (!tables.includes("PaymentRequests")) return;
    const columns = await queryInterface.describeTable("PaymentRequests");
    if (!columns.expiryWarningSentAt) {
      await queryInterface.addColumn("PaymentRequests", "expiryWarningSentAt", {
        type: Sequelize.DATE,
        allowNull: true,
      });
    }
  },

  down: async (queryInterface) => {
    const tables = await queryInterface.showAllTables();
    if (!tables.includes("PaymentRequests")) return;
    const columns = await queryInterface.describeTable("PaymentRequests");
    if (columns.expiryWarningSentAt) await queryInterface.removeColumn("PaymentRequests", "expiryWarningSentAt");
  },
};
